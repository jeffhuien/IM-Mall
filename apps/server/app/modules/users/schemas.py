from app.core.schemas import ApiModel


class CurrentUser(ApiModel):
    id: int
    username: str
    display_name: str
    # 演示账号没有邮箱。
    email: str | None
