import datetime


def now():
    """获取当前时间 UTC"""
    return datetime.datetime.now(datetime.UTC)
