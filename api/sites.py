import os
import sys
from pathlib import Path

# Configure matplotlib config dir for serverless read-only filesystem
os.environ.setdefault("MPLCONFIGDIR", "/tmp/matplotlib")

# Add project root directory to Python module search path
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app import app
handler = app
