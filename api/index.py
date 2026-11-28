import os
import sys
from pathlib import Path

# Configure matplotlib config dir for serverless read-only filesystem
os.environ.setdefault("MPLCONFIGDIR", "/tmp/matplotlib")

# Add project root directory to Python module search path
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

class VercelPathFix:
    """WSGI middleware to normalize PATH_INFO when Vercel internal rewrites point to /api/index"""
    def __init__(self, wsgi_app):
        self.wsgi_app = wsgi_app

    def __call__(self, environ, start_response):
        path_info = environ.get("PATH_INFO", "")
        matched = environ.get("HTTP_X_MATCHED_PATH") or environ.get("HTTP_X_NOW_ROUTE_MATCHES")

        if path_info in ("/api/index", "/api/index.py", "/api"):
            environ["PATH_INFO"] = matched if (matched and not matched.startswith("/api/index")) else "/"
        elif path_info.startswith("/api/index/"):
            environ["PATH_INFO"] = path_info[len("/api/index"):]
        elif path_info.startswith("/api/index.py/"):
            environ["PATH_INFO"] = path_info[len("/api/index.py"):]

        return self.wsgi_app(environ, start_response)


try:
    from app import app
    app.wsgi_app = VercelPathFix(app.wsgi_app)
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
