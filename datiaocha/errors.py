"""只允许将明确可公开的消息传给浏览器。"""

from flask import Flask, jsonify
from werkzeug.exceptions import HTTPException

from .clients.steam import SteamError, SteamLimit, SteamNotFound


class AppError(Exception):
    def __init__(self, message: str, status: int = 400, *, retry_after: int = 60):
        super().__init__(message)
        self.status = status
        self.retry_after = retry_after


def register_error_handlers(app: Flask):
    @app.errorhandler(Exception)
    def handle(exc):
        headers = {}
        if isinstance(exc, AppError):
            status, message = exc.status, str(exc)
        elif isinstance(exc, SteamError):
            status = (
                429
                if isinstance(exc, SteamLimit)
                else 404
                if isinstance(exc, SteamNotFound)
                else 502
            )
            message = str(exc)
        elif isinstance(exc, HTTPException):
            status = exc.code
            message = {404: "资源不存在", 405: "请求方法不允许", 413: "报告过大，请选择摘要"}.get(
                status, "请求格式不正确"
            )
        else:
            app.logger.error("请求处理异常 %s", type(exc).__name__)
            status, message = 500, "服务暂时不可用，请重试。"
        if status == 429:
            headers["Retry-After"] = str(getattr(exc, "retry_after", 60))
        return jsonify(ok=False, error=message), status, headers
