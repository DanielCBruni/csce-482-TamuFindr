import logging
import re
import stat
import time

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from models import ItemImage

logger = logging.getLogger(__name__)
IMAGE_KEY = re.compile(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.webp")


def remove_orphan_item_images(directory, engine):
    # Give the web app time to commit a report after it writes the image.
    cutoff = time.time() - 3600
    candidates = []
    try:
        for path in directory.iterdir():
            if not IMAGE_KEY.fullmatch(path.name):
                continue
            try:
                info = path.lstat()
            except FileNotFoundError:
                continue
            except OSError:
                logger.exception("Cannot inspect item photo %s; will retry.", path.name)
                continue
            if stat.S_ISREG(info.st_mode) and info.st_mtime <= cutoff:
                candidates.append(path)
    except FileNotFoundError:
        return 0
    except OSError:
        logger.exception("Cannot list item photos; will retry.")
        return 0

    if not candidates:
        return 0

    try:
        with Session(engine) as session:
            referenced = set(session.scalars(select(ItemImage.imageKey)))
    except SQLAlchemyError:
        logger.exception("Cannot check item photo references; skipped file cleanup.")
        return 0

    removed = 0
    for path in candidates:
        if path.name in referenced:
            continue
        try:
            path.unlink()
        except FileNotFoundError:
            continue
        except OSError:
            logger.exception("Cannot remove item photo %s; will retry.", path.name)
        else:
            removed += 1
    return removed
