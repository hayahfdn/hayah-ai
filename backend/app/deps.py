from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Role, User
from app.security import decode_access_token

bearer = HTTPBearer(auto_error=False)

# Role groups used by the routers.
ALL_ROLES = set(Role)
MANAGERS = {Role.super_admin, Role.operations_manager}
ADMINS = {Role.super_admin}
FIELD_WRITERS = {Role.super_admin, Role.operations_manager, Role.staff, Role.contractor}
PROJECT_CREATORS = {Role.super_admin, Role.operations_manager, Role.staff}
# Who may give a well, sacrifice or suqya order another number (Hayah, 17 Dec 2026: editable everywhere,
# by managers and employees; every change is audited and can be undone). Contractors and maintenance never.
NUMBER_EDITORS = PROJECT_CREATORS
# Managers run the operations. Money (cost, profit, the finance workbook, Wise) is narrower since 18 Dec 2026:
# only the people with users.can_see_profit (Ghazi and Hayah). Use sees_money(user), never a role check.


def sees_profit(user: User) -> bool:
    """Profit (the profit columns, the Financial Summary, profit talk in the help assistant) is for the people
    Hayah named: Ghazi and Hayah (18 Dec 2026). Other managers still see costs. The switch is per person
    (users.can_see_profit) and only someone who already sees profit can give it to another person.
    Other managers see the selling price only, like employees."""
    return bool(user and user.is_active and user.can_see_profit and user.role in MANAGERS)


# Hayah chose (18 Dec 2026): cost is hidden from other managers too, like from employees.
sees_money = sees_profit


MAINTENANCE_WRITERS = {Role.super_admin, Role.operations_manager, Role.maintenance}


def get_current_user(creds: HTTPAuthorizationCredentials | None = Depends(bearer),
                     db: Session = Depends(get_db)) -> User:
    if not creds:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    try:
        payload = decode_access_token(creds.credentials)
    except Exception:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token")
    user = db.get(User, int(payload["sub"]))
    if not user or not user.is_active or user.token_version != payload.get("tv"):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session no longer valid")
    return user


def require_roles(*roles: Role | set):
    allowed: set = set()
    for r in roles:
        allowed |= r if isinstance(r, set) else {r}

    def checker(user: User = Depends(get_current_user)) -> User:
        if user.role not in allowed:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your role cannot perform this action")
        return user
    return checker


def client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def require_profit_viewer(user: User = Depends(get_current_user)) -> User:
    if not sees_profit(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Cost, profit and money pages are for Ghazi and Hayah only")
    return user
