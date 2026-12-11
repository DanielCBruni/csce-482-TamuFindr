import logging
import sys
import uuid
from datetime import datetime, timedelta, timezone
from time import monotonic

from sqlalchemy import create_engine, delete, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, joinedload, selectinload

from config import (
    DATABASE_URL, ITEM_IMAGE_DIR, MAX_INCIDENT_DAYS_DIFF,
    MATCH_ATTRIBUTE_WEIGHT, MATCH_IMAGE_WEIGHT, MATCH_LOG_LEVEL,
)
from image_cleanup import remove_orphan_item_images
from image_similarity import image_similarity
from models import ItemImage, Item, ItemType, ItemStatus, ItemMatch, MatchStatus
from scoring import calculate_match_score, qualifies_for_persistence

logger = logging.getLogger(__name__)
# A fixed, application-specific transaction lock also covers manual invocations.
MATCHING_LOCK_KEY = 0x54414D5546494E44


def blend_scores(
    attribute_score: float, image_score: float | None, attribute_weight: float, image_weight: float,
) -> float:
    if image_score is None or image_weight == 0:
        return attribute_score
    # Normalize before summing to avoid overflow for very large finite weights.
    scale = max(attribute_weight, image_weight)
    attribute_weight /= scale
    image_weight /= scale
    return (attribute_weight * attribute_score + image_weight * image_score) / (
        attribute_weight + image_weight
    )


def run_matching_batch(batch_engine=None):
    if batch_engine is None:
        database_url = make_url(DATABASE_URL).set(drivername="postgresql+psycopg")
        database_url = database_url.difference_update_query(["schema"])
        batch_engine = create_engine(database_url, echo=False, hide_parameters=True)

    load_options = [joinedload(Item.location)]
    if MATCH_IMAGE_WEIGHT:
        load_options.append(
            selectinload(Item.images.and_(ItemImage.isPrimary.is_(True))).load_only(
                ItemImage.embedding, ItemImage.embeddingModel,
            )
        )

    started = monotonic()
    upserted = 0
    expired = 0
    purged = 0
    candidates_scored = 0
    # Prisma uses timestamp without time zone, with UTC values.
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    # Commit everything together, or roll back on failure. The lock is released
    # automatically when this transaction ends, including on process termination.
    with Session(batch_engine) as session, session.begin():
        acquired = session.scalar(
            text("SELECT pg_try_advisory_xact_lock(:key)"),
            {"key": MATCHING_LOCK_KEY},
        )
        if not acquired:
            logger.info("Matching skipped: another batch is already running.")
            return

        purge_result = session.execute(
            delete(Item)
            .where(
                Item.softDeletedAt.is_not(None),
                Item.softDeletedAt <= now - timedelta(days=30),
            )
            .execution_options(synchronize_session=False)
        )
        purged = purge_result.rowcount

        lost_items = session.scalars(
            select(Item)
            .options(*load_options)
            .where(Item.type == ItemType.LOST, Item.status == ItemStatus.OPEN)
        ).all()
        logger.info("Loaded %d OPEN lost items for processing.", len(lost_items))

        # Expire suggestions for reports that are no longer eligible, even when
        # there are no open lost reports. Keep staff decisions intact.
        open_lost_ids = select(Item.id).where(
            Item.type == ItemType.LOST, Item.status == ItemStatus.OPEN
        )
        open_found_ids = select(Item.id).where(
            Item.type == ItemType.FOUND, Item.status == ItemStatus.OPEN
        )
        result = session.execute(
            update(ItemMatch)
            .where(
                ItemMatch.status == MatchStatus.PENDING,
                or_(
                    ItemMatch.lostItemId.not_in(open_lost_ids),
                    ItemMatch.potentialMatchId.not_in(open_found_ids),
                ),
            )
            .values(status=MatchStatus.EXPIRED, updatedAt=now)
            .execution_options(synchronize_session=False)
        )
        expired += result.rowcount

        for lost in lost_items:
            min_date = lost.incidentDate - timedelta(days=MAX_INCIDENT_DAYS_DIFF)
            max_date = lost.incidentDate + timedelta(days=MAX_INCIDENT_DAYS_DIFF)
            candidates = session.scalars(
                select(Item)
                .options(*load_options)
                .where(
                    Item.type == ItemType.FOUND,
                    Item.status == ItemStatus.OPEN,
                    Item.categoryId == lost.categoryId,
                    Item.incidentDate.between(min_date, max_date),
                )
            ).all()

            matches_to_upsert = []
            qualifying_ids = []
            candidates_scored += len(candidates)
            for found in candidates:
                attribute_score, details = calculate_match_score(lost, found)
                image_score = None
                if MATCH_IMAGE_WEIGHT and details["eligible"] and lost.images and found.images:
                    left, right = lost.images[0], found.images[0]
                    image_score = image_similarity(
                        left.embedding, right.embedding, left.embeddingModel, right.embeddingModel,
                    )
                final_score = blend_scores(
                    attribute_score, image_score, MATCH_ATTRIBUTE_WEIGHT, MATCH_IMAGE_WEIGHT,
                )
                details.update(
                    combinedAlgorithmVersion="v1",
                    attributeScore=attribute_score,
                    imageScore=image_score,
                    finalScore=final_score,
                    imageScoreUsed=image_score is not None,
                )
                qualifies = qualifies_for_persistence(final_score, details)
                logger.debug(
                    "Match scored: lost=%s found=%s attribute=%s image=%s final=%s qualifies=%s",
                    lost.id, found.id, attribute_score, image_score, final_score, qualifies,
                )
                if qualifies:
                    qualifying_ids.append(found.id)
                    matches_to_upsert.append({
                        "id": f"cuid_{uuid.uuid4().hex[:20]}",
                        "lostItemId": lost.id,
                        "potentialMatchId": found.id,
                        "score": final_score,
                        "scoreDetails": details,
                        "status": MatchStatus.PENDING,
                        "createdAt": now,
                        "updatedAt": now,
                    })

            # This covers score drops and changes to category/date filters.
            result = session.execute(
                update(ItemMatch)
                .where(
                    ItemMatch.lostItemId == lost.id,
                    ItemMatch.status == MatchStatus.PENDING,
                    ItemMatch.potentialMatchId.not_in(qualifying_ids),
                )
                .values(status=MatchStatus.EXPIRED, updatedAt=now)
                .execution_options(synchronize_session=False)
            )
            expired += result.rowcount

            if matches_to_upsert:
                stmt = insert(ItemMatch).values(matches_to_upsert)
                upsert_stmt = stmt.on_conflict_do_update(
                    index_elements=["lostItemId", "potentialMatchId"],
                    set_={
                        "score": stmt.excluded.score,
                        "scoreDetails": stmt.excluded.scoreDetails,
                        "status": stmt.excluded.status,
                        "updatedAt": stmt.excluded.updatedAt,
                    },
                    # Revive expired suggestions when they qualify again;
                    # never overwrite confirmed or rejected staff decisions.
                    where=ItemMatch.status.in_([
                        MatchStatus.PENDING, MatchStatus.EXPIRED,
                    ]),
                ).returning(ItemMatch.id)
                upserted += len(session.scalars(upsert_stmt).all())

    # The purge cascades to ItemImage rows. Check files only after that transaction commits.
    images_removed = remove_orphan_item_images(ITEM_IMAGE_DIR, batch_engine)
    logger.info(
        "Matching completed: lost=%d candidates=%d upserted=%d expired=%d purged=%d "
        "images_removed=%d elapsed=%.2fs",
        len(lost_items), candidates_scored, upserted, expired, purged, images_removed,
        monotonic() - started,
    )


if __name__ == "__main__":
    logging.basicConfig(
        level=MATCH_LOG_LEVEL,
        format="%(asctime)s %(levelname)s %(message)s",
        stream=sys.stdout,
    )
    try:
        run_matching_batch()
    except Exception:
        logger.exception("Matching failed; database changes rolled back.")
        sys.exit(1)
