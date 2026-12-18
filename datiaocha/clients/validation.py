"""检查上游 JSON。缺失的可选字段可回退，类型错误不能当成零。"""

import math

from ..errors import AppError


def invalid():
    return AppError("平台返回的数据格式异常，请稍后重试。", 502)


def mapping(value):
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise invalid()
    return value


def text(value, default=""):
    if value is None or value == "":
        return default
    if not isinstance(value, str):
        raise invalid()
    return value


def integer(value, minimum=0, maximum=2**53 - 1):
    if type(value) is not int or not minimum <= value <= maximum:
        raise invalid()
    return value


def score(value):
    if value is None:
        return 0
    if type(value) not in (int, float) or not 0 <= value <= 10 or not math.isfinite(value):
        raise invalid()
    return value
