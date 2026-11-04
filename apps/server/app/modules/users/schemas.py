from app.core.schemas import ApiModel


class CurrentUser(ApiModel):
    id: int
    username: str
    display_name: str
