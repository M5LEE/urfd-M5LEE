"""Synthetic fixtures only. No live credentials, radio or network needed."""

import os
import sys
import unittest
from pathlib import Path

os.chdir(Path(__file__).resolve().parent)
os.environ.update(
    APRS_REFLECTOR="URF001",
    APRS_YSF_NUMBER="12345",
    APRS_STATION="N0LAB",
    APRS_LOGIN="N0GAT",
    APRS_HOST="example.invalid",
    APRS_PORT="14580",
)
suite = unittest.defaultTestLoader.discover(".")
sys.exit(not unittest.TextTestRunner().run(suite).wasSuccessful())
