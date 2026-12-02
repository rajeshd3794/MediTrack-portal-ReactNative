import multiprocessing
import os

bind = f"0.0.0.0:{os.getenv('PORT', '3000')}"
worker_class = "uvicorn.workers.UvicornWorker"
workers = int(os.getenv("WEB_CONCURRENCY", str(max(2, multiprocessing.cpu_count() * 2 + 1))))
backlog = int(os.getenv("GUNICORN_BACKLOG", "4096"))
keepalive = int(os.getenv("GUNICORN_KEEPALIVE", "30"))
timeout = int(os.getenv("GUNICORN_TIMEOUT", "30"))
graceful_timeout = 30
max_requests = int(os.getenv("GUNICORN_MAX_REQUESTS", "10000"))
max_requests_jitter = 1000
preload_app = True
accesslog = "-"
errorlog = "-"
loglevel = os.getenv("LOG_LEVEL", "info")
