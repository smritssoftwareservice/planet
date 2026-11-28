import os
import sys
from pathlib import Path

# Configure matplotlib config dir for serverless read-only filesystem
os.environ.setdefault("MPLCONFIGDIR", "/tmp/matplotlib")

# Add project root directory to Python module search path
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

class VercelApiRouter:
    """WSGI middleware to normalize PATH_INFO for Vercel Serverless Function rewrites"""
    def __init__(self, wsgi_app):
        self.wsgi_app = wsgi_app

    def __call__(self, environ, start_response):
        query = environ.get("QUERY_STRING", "")
        if "__api_path=" in query:
            from urllib.parse import parse_qs
            params = parse_qs(query)
            if "__api_path" in params and params["__api_path"]:
                sub = params["__api_path"][0].lstrip("/")
                environ["PATH_INFO"] = f"/api/{sub}"
                clean_query = "&".join(p for p in query.split("&") if not p.startswith("__api_path="))
                environ["QUERY_STRING"] = clean_query
        return self.wsgi_app(environ, start_response)

try:
    from app import app
    app.wsgi_app = VercelApiRouter(app.wsgi_app)
    handler = app
except Exception as e:
    import traceback
    from flask import Flask, jsonify

    err_tb = traceback.format_exc()
    print("FATAL ERROR initializing TerraFlood GIS on Vercel:\n", err_tb)

    app = Flask(__name__)
    handler = app

    @app.route("/", defaults={"path": ""})
    @app.route("/<path:path>")
    def catch_all(path):
        return jsonify({"error": "TerraFlood GIS Startup Error", "details": err_tb}), 500
