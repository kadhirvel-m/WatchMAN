package httpapi

import "github.com/watchman/gateway/internal/domain"

func permissionsList() []domain.PermissionInfo { return domain.PermissionCatalog }

func globalTarget() domain.Target { return domain.Global() }
