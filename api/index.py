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
    """WSGI middleware to normalize PATH_INFO when Vercel internal rewrites route via __path parameter or proxy headers"""
    def __init__(self, wsgi_app):
        self.wsgi_app = wsgi_app

    def __call__(self, environ, start_response):
        query = environ.get("QUERY_STRING", "")
        if "__path=" in query:
            from urllib.parse import parse_qs
            params = parse_qs(query)
            if "__path" in params and params["__path"]:
                target_path = "/" + params["__path"][0].lstrip("/")
                environ["PATH_INFO"] = target_path
                clean_query = "&".join(p for p in query.split("&") if not p.startswith("__path="))
                environ["QUERY_STRING"] = clean_query
        elif environ.get("HTTP_X_FORWARDED_URI"):
            fwd = environ["HTTP_X_FORWARDED_URI"].split("?")[0]
            if fwd and not fwd.startswith("/api/index"):
                environ["PATH_INFO"] = fwd
        elif environ.get("RAW_URI"):
            raw = environ["RAW_URI"].split("?")[0]
            if raw and not raw.startswith("/api/index"):
                environ["PATH_INFO"] = raw
        elif environ.get("REQUEST_URI"):
            req = environ["REQUEST_URI"].split("?")[0]
            if req and not req.startswith("/api/index"):
                environ["PATH_INFO"] = req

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
