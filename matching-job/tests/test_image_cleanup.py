import os
import tempfile
import time
import unittest
from pathlib import Path
from uuid import uuid4

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from image_cleanup import remove_orphan_item_images
from models import ItemImage


class ItemImageCleanupTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.directory = Path(folder.name)
        self.engine = create_engine("sqlite://")
        self.addCleanup(self.engine.dispose)

    def write_image(self, age=7200, filename=None):
        path = self.directory / (filename or f"{uuid4()}.webp")
        path.write_bytes(b"photo")
        timestamp = time.time() - age
        os.utime(path, (timestamp, timestamp))
        return path

    def test_only_old_unreferenced_files_are_removed(self):
        ItemImage.__table__.create(self.engine)
        referenced = self.write_image()
        orphan = self.write_image()
        recent = self.write_image(age=10)
        unrelated = self.write_image(filename="unmanaged.webp")
        symlink = self.directory / f"{uuid4()}.webp"
        symlink.symlink_to(referenced)
        with Session(self.engine) as session, session.begin():
            session.add(ItemImage(id="referenced", imageKey=referenced.name, itemId="fixture", isPrimary=True))

        self.assertEqual(remove_orphan_item_images(self.directory, self.engine), 1)
        self.assertFalse(orphan.exists())
        self.assertEqual(set(self.directory.iterdir()), {referenced, recent, unrelated, symlink})
        self.assertEqual(remove_orphan_item_images(self.directory, self.engine), 0)

    def test_database_failure_preserves_orphans_for_retry(self):
        orphan = self.write_image()
        with self.assertLogs("image_cleanup", level="ERROR"):
            self.assertEqual(remove_orphan_item_images(self.directory, self.engine), 0)
        self.assertTrue(orphan.exists())

        ItemImage.__table__.create(self.engine)
        self.assertEqual(remove_orphan_item_images(self.directory, self.engine), 1)
        self.assertFalse(orphan.exists())
