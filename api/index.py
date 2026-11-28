import os
import sys
from pathlib import Path

# Configure matplotlib config dir for serverless read-only filesystem
os.environ.setdefault("MPLCONFIGDIR", "/tmp/matplotlib")

# Add project root directory to Python module search path
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

try:
    from app import app
    handler = app
except Exception as e:
    import traceback
    from flask import Flask, Response, jsonify

    err_tb = traceback.format_exc()
    print("FATAL ERROR initializing TerraFlood GIS on Vercel:\n", err_tb)

    app = Flask(__name__)
    handler = app

    @app.route("/", defaults={"path": ""})
    @app.route("/<path:path>")
    def catch_all(path):
        return (
            f"<h2>TerraFlood GIS Startup Error</h2>"
            f"<pre style='color:red; background:#111; padding:16px; border-radius:8px;'>{err_tb}</pre>",
            500,
            {"Content-Type": "text/html; charset=utf-8"},
        )
