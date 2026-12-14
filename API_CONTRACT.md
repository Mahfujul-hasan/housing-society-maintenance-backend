# API contract (v1)

This contract is shared by the mock server in this repo and the real backend that will replace it. The frontend codes against this contract, never against json-server. Any backend that follows it can be swapped in by changing `VITE_API_URL`.

- Base URL: `{host}/api/v1`
- Content type: `application/json`, except uploads (`multipart/form-data`) and CSV exports (`text/csv`)
- Time: ISO-8601 UTC strings (`2026-12-09T08:30:00.000Z`). Date-only fields use `YYYY-MM-DD` in society local time (`Asia/Dhaka`, UTC+6).
- IDs: UUID strings. Human references: `CMP-2026-00042`, `WO-…`, `INC-…`, `LV-…`.
- Text in the data stays language-neutral: status, type and priority are codes, and the UI translates them. Records with a translatable name carry `name` plus `nameBn`.

---

## 1. Envelopes

### Single resource

```json
{ "data": { "id": "…", "status": "submitted", "allowedActions": ["start_review", "reject"] } }
```

### List

```json
{
  "data": [ … ],
  "meta": { "page": 1, "limit": 20, "total": 148, "totalPages": 8 }
}
```

### Error

```json
{ "statusCode": 422, "error": "Unprocessable Entity", "message": "Validation failed",
  "details": [{ "field": "description", "message": "is required" }] }
```

| Status | Meaning |
| --- | --- |
| 400 | Malformed request (for example, invalid JSON) |
| 401 | Missing, expired or invalid token. The client tries one refresh, then logs out. |
| 403 | Authenticated, but missing the permission |
| 404 | Not found **or not visible to you**. Records outside your scope always return 404 and never 403, so their existence is not revealed. |
| 409 | Workflow conflict. `details` = `{ from, to, allowed }` |
| 413 / 415 | Upload too large or the wrong type |
| 422 | Validation failed. `details[]` = `{ field, message }`; nested fields use dot paths such as `audience.ids`. |

`204 No Content` is returned for deletes and for logout.

---

## 2. List query parameters

| Param | Example | Notes |
| --- | --- | --- |
| `page` | `2` | Starts at 1 |
| `limit` | `50` | Default 20, maximum 100 |
| `sort` | `-createdAt`, `priority` | A leading `-` sorts descending |
| `search` | `pump` | Case-insensitive search across the resource's text fields |
| `<filter>` | `status=assigned,in_progress` | Whitelisted per resource. A comma means OR. |
| `from` / `to` | `2026-11-01` / `2026-11-30` | Applied to the resource's main date field |

Each resource also has its own boolean or computed filters, such as `overdue=true`, `escalated=true`, `mine=true`, `unread=true`, `live=true` and `open=true`. Unknown parameters are ignored.

---

## 3. Auth

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| POST | `/auth/login` | `{ identifier, password }` (identifier = email or phone) | `{ tokenType, accessToken, refreshToken, expiresIn, user }` |
| POST | `/auth/refresh` | `{ refreshToken }` | Same shape as login. Refresh tokens rotate: each one works once. |
| POST | `/auth/logout` | `{ refreshToken? }` | 204 |
| GET | `/auth/me` | | The current user |
| POST | `/auth/change-password` | `{ currentPassword, newPassword }` | 204 |
| POST | `/auth/forgot-password` | `{ identifier }` | 202. The mock server prints the reset token to its console. |
| POST | `/auth/reset-password` | `{ token, password }` | 204 |
| POST | `/auth/accept-invite` | `{ token, password }` | Same shape as login |

Send `Authorization: Bearer <accessToken>` on every other call.

The `user` / `me` object looks like this:

```json
{
  "id": "…", "name": "Sadia Islam", "email": "tenant@society.test", "phone": "017…",
  "role": "tenant", "roleName": "Tenant", "roleNameBn": "ভাড়াটিয়া",
  "permissions": ["complaint.create", "complaint.view.own", "…"],
  "society": { "id": "…", "name": "Green Valley Housing Society", "code": "GVHS", "timezone": "Asia/Dhaka" },
  "preferences": { "palette": "navy-teal", "mode": "system", "language": "bn", "density": "comfortable",
                   "notifications": { "inApp": true, "email": false, "push": false } },
  "staffProfile": null,
  "memberships": [{ "propertyId": "…", "unitCode": "A-1B", "relationship": "tenant" }]
}
```

**RBAC rule for clients:** hide or show UI from `permissions`, never from `role`. Roles are only default permission bundles, and admins can edit them through `/roles/:id/permissions`. The server still enforces every check.

### Permission codes

`GET /permissions` returns the groups with labels. Codes:

- **Society:** `society.view|manage`, `settings.manage`
- **Locations and assets:** `location.view|manage`, `asset.view|manage`
- **Properties:** `property.view.all|own`
- **People:** `resident.view|manage`, `staff.view|manage`, `user.contact.view`, `role.view|manage`
- **Complaints:** `complaint.create`, `.view.all`, `.view.scoped`, `.view.own`, `.comment`, `.comment.internal`, `.review`, `.reject`, `.assign`, `.close`, `.feedback`
- **Work orders:** `work-order.create`, `.view.all`, `.view.scoped`, `.view.assigned`, `.execute`, `.assign`, `.verify`, `.cancel`
- **Maintenance:** `maintenance.view|manage`
- **Roster:** `shift.manage`, `roster.view.all|own`, `roster.generate`, `roster.publish`
- **Attendance:** `attendance.self`, `.view.all|scoped|own`, `.record`, `.correct`
- **Leave:** `leave.request`, `.view.all|scoped|own`, `.recommend`, `.approve`
- **Communication:** `announcement.view|manage`, `staff-message.send`, `staff-message.view.all`
- **Security:** `incident.report|view.all|view.own|respond|manage`, `patrol.record|view|manage`, `emergency-contact.view|manage`
- **Insights:** `report.view.all|scoped`, `audit.view`, `job.run`

---

## 4. Workflow records

Complaints, work orders, leave requests and incidents include an `allowedActions: string[]` field. The server computes it for the current user from the record's status, the user's permissions and their relation to the record. Render action buttons from this list only; do not re-implement the state machines in the client.

### Complaint statuses

`submitted → under_review → (need_information ↔ under_review) → accepted → assigned → in_progress → resolved → closed`, and also `rejected`, `closed → reopened` (within `settings.reopenWindowDays`).

The work order drives the complaint: starting it sets the complaint to `in_progress`; when every linked order is submitted, the complaint becomes `resolved`; when every linked order is verified, it becomes `closed`.

Complaint actions:

| Action | Endpoint |
| --- | --- |
| `start_review` | `POST /complaints/:id/start-review` |
| `request_info` | `POST /complaints/:id/request-info` |
| `provide_info` | `POST /complaints/:id/provide-info` |
| `accept` | `POST /complaints/:id/accept` |
| `reject` | `POST /complaints/:id/reject` |
| `merge` | `POST /complaints/:id/merge` |
| `assign` | `POST /complaints/:id/assign` |
| `convert_to_work_order` | `POST /complaints/:id/convert-to-work-order` |
| `close` | `POST /complaints/:id/close` |
| `reopen` | `POST /complaints/:id/reopen` |
| `give_feedback` | `POST /complaints/:id/feedback` |
| `comment` | `POST /complaints/:id/comments` |
| `edit` | `PATCH /complaints/:id` |

### Work order statuses

`unassigned → assigned → accepted → in_progress ↔ paused → submitted → closed`, with `submitted → in_progress` when verification returns the work, and `cancelled`.

Actions:

| Action | Endpoint |
| --- | --- |
| `assign` | `POST /work-orders/:id/assign` |
| `accept` | `POST /work-orders/:id/accept` |
| `decline` | `POST /work-orders/:id/decline` |
| `start` | `POST /work-orders/:id/start` |
| `pause` | `POST /work-orders/:id/pause` |
| `resume` | `POST /work-orders/:id/resume` |
| `add_update` | `POST /work-orders/:id/updates` |
| `update_checklist` | `PATCH /work-orders/:id/checklist/:itemId` |
| `submit` | `POST /work-orders/:id/submit` (fails while a required checklist item is open) |
| `verify` | `POST /work-orders/:id/verify` with `{ result: approved \| returned, comment, newDueAt }` |
| `cancel` | `POST /work-orders/:id/cancel` |
| `follow_up` | `POST /work-orders/:id/follow-up` |

### Idempotency

The create endpoints that a phone may retry on a flaky network accept an `Idempotency-Key: <uuid>` header:

- `POST /complaints`
- `POST /complaints/:id/convert-to-work-order`

When the same key is sent again by the same user, the server returns the original response instead of creating a duplicate.

---

## 5. Resources

Unless the table says otherwise, standard CRUD is available:

- `GET /x` (list)
- `GET /x/:id`
- `POST /x`
- `PATCH /x/:id`
- `DELETE /x/:id` (soft delete where it applies)

| Resource | Extra endpoints |
| --- | --- |
| `/me` | `PATCH /me`, `GET /me/preferences`, `PATCH /me/preferences` (palette `navy-teal \| forest-sage \| charcoal-emerald \| brown-orange \| premium-emerald \| sea-salt`, mode `light \| dark \| system`, language `en \| bn`, density, notifications) |
| `/society` | `GET`, `PATCH` (settings are deep-merged) |
| `/roles`, `/permissions` | `PUT /roles/:id/permissions` |
| `/users` | `/:id/deactivate`, `/:id/activate`, `/:id/change-role`, `/:id/resend-invite`. Creating a user without a password returns an `invited` user. |
| `/blocks`, `/locations`, `/properties`, `/memberships`, `/assets` | `POST /locations/:id/inspections`, `POST /memberships/:id/end`, `GET /assets/:id/history` |
| `/departments`, `/skills`, `/teams`, `/shifts`, `/staff` | Staff detail includes `stats`. Emergency contacts are visible only to the staff member, their supervisor and staff managers. |
| `/complaint-categories`, `/sla-rules` | `sla-rules` is update-only |
| `/complaints` | See section 4, plus `GET /:id/timeline` and `GET\|POST /:id/comments` (`visibility: public \| internal`) |
| `/work-orders` | See section 4, plus `GET /:id/updates` |
| `/maintenance-plans` | `GET /calendar?from&to` (93 days at most), `POST /run-due`, `POST /:id/generate` |
| `/rosters` | `GET /my-duties`, `GET /on-duty`, `POST /generate`, `POST /:id/validate`, `GET /:id/candidates`, `POST\|PATCH\|DELETE /:id/assignments[/:assignmentId]`, `POST /:id/assignments/:assignmentId/replace`, `POST /:id/publish`, `GET /:id/versions[/:version]` |
| `/attendance` | `GET /today`, `POST /check-in`, `POST /check-out`, `POST /` (supervisor entry), `POST /:id/correct` |
| `/leave-requests` | `/:id/recommend`, `/approve`, `/reject`, `/request-clarification`, `/clarify`, `/cancel` |
| `/announcements` | `/:id/publish`, `/archive`, `/acknowledge`, `GET /:id/acknowledgements`. Only drafts can be edited or deleted. |
| `/notifications` | `GET /unread-count`, `POST /read-all`, `POST /:id/read`. The list accepts `?unread=true`. |
| `/staff-messages` | `/:id/acknowledge`, `/:id/resolve` |
| `/incidents` | `/:id/acknowledge`, `/updates`, `/stabilize`, `/work-orders`, `/close` |
| `/patrol-checklists`, `/patrol-rounds`, `/emergency-contacts` | CRUD |
| `/dashboard/summary` | One endpoint for every role. See §5.1. |
| `/reports/{complaints,sla-performance,repeat-issues,staff-workload,maintenance,work-orders}` | `?from&to`, `?groupBy=` (complaints), `?format=csv` |
| `/audit-logs` | Read only. `?actionPrefix=complaint.` |
| `/uploads` | `POST` multipart, field `file`, at most 5 MB (jpeg, png, webp, mp4, pdf). The response is `{ id, url, fileName, mimeType, size }`; send `attachmentIds: [id]` with the record that owns the file. |
| `/jobs/run` | `POST { job: maintenance \| escalation \| work-order-reminders }` (requires `job.run`) |

### 5.1 Dashboard: `GET /dashboard/summary`

Every role uses this same endpoint. Two things decide what comes back:

1. **Which sections:** the caller's **permissions**, never their role name. A section appears only when its permission is held, so editing a role's permissions changes its dashboard.
2. **What is counted:** **record visibility**, using the same scoping as the list endpoints. The `complaints` section is society-wide for an admin and covers only their zones for a supervisor.

Optional: `?sections=myTasks,announcements` returns only those sections (for refreshing a single widget). Sections the caller isn't allowed are still omitted.

```json
{
  "data": {
    "generatedAt": "2026-12-09T08:00:00.000Z",
    "date": "2026-12-09",
    "timezone": "Asia/Dhaka",
    "scope": { "level": "zone", "zones": [{ "id": "…", "code": "A", "name": "Block A" }] },
    "sections": {
      "complaints": {
        "resource": "complaints",
        "tiles": [
          { "key": "overdue", "count": 3, "filters": { "status": "submitted,…,reopened", "overdue": "true" } }
        ]
      },
      "verificationQueue": { "resource": "work-orders", "tiles": [ … ], "items": [ …5 compact work orders ] },
      "team": { "resource": "attendance", "date": "2026-12-09", "scheduled": 15, "tiles": [
        { "key": "on_leave", "count": 1, "filters": { … }, "resource": "leave-requests" }
      ] },
      "incidents": {
        "resource": "incidents",
        "bySeverity": [{ "key": "emergency", "count": 1, "filters": { "open": "true", "severity": "emergency" } }, … ],
        "trend": [{ "key": "2026-12-09", "count": 3, "filters": { "from": "2026-12-09", "to": "2026-12-09" } }, … ],
        "tiles": [ … ],
        "items": [ …5 compact incidents ]
      }
    }
  }
}
```

`scope.level` is `society`, `zone` or `self`.

**Tile contract:** open `GET /<tile.resource ?? section.resource>?<tile.filters>` and the list's `meta.total` equals `tile.count`. The server computes each count by running that list's own filters over the same visible rows, and `pnpm smoke` checks every tile against its list for every role.

**Breakdowns and series.** Some sections carry extra arrays of the same tile shape, so a client can draw a chart whose every point still deep-links to the rows behind it. They obey the tile contract exactly like `tiles` does, and they are not in `tiles` because they are not headline counts:

| Field | Section | Each entry's `key` | What it covers |
| --- | --- | --- | --- |
| `byPriority` | `complaints` | `emergency` · `high` · `medium` · `low` | open complaints by priority; mutually exclusive, so the entries sum to the open total |
| `bySeverity` | `incidents` | `emergency` · `high` · `medium` · `low` | open incidents by severity; mutually exclusive |
| `trend` | `incidents` | society-local date | incidents reported on each of the last 14 days, oldest first |
| `trend` | `patrols` | society-local date | rounds completed on each of the last 7 days, oldest first |
| `dueByDay` | `maintenance` | society-local date | preventive work falling due on each of the next 7 days, today first |

A `tiles` entry may overlap another (`overdue` is a subset of the open statuses), so **tiles must never be charted as a composition**. The `by*` breakdowns are the only fields guaranteed to be mutually exclusive.

| Section | Shown when the caller has | Tiles / content |
| --- | --- | --- |
| `myDuty` | `roster.view.own` | today's published duty, today's attendance, supervisor, upcoming 6 days |
| `myTasks` | `work-order.execute` | assigned · in_progress · due_today · overdue (all `mine=true`), next 5 tasks |
| `myComplaints` | `complaint.view.own` | open · need_information · resolved · awaiting_feedback · shared_with_me (owners, when tenants shared), 5 recent |
| `properties` | `property.view.own` | my units with relationship and occupancy |
| `complaints` | `complaint.view.all` or `.view.scoped` | new · under_review · unassigned · in_progress · awaiting_closure · overdue · escalated · emergency_open, `byPriority` |
| `workOrders` | `work-order.view.all` or `.view.scoped` | unassigned · in_progress · awaiting_verification · due_today · overdue |
| `verificationQueue` | `work-order.verify` | awaiting_verification, the 5 oldest submissions |
| `incidents` | `incident.view.all` | open · emergency_open · last_7_days, `bySeverity`, `trend`, top 5 by severity |
| `patrols` | `patrol.record` or `patrol.manage` | completed_today · in_progress, `issuesFoundToday`, `trend` |
| `team` | `attendance.view.all` or `.view.scoped` | `scheduled`, checked_in · late · absent · on_leave · rosters_need_cover |
| `leaveApprovals` | `leave.approve` or `leave.recommend` | awaiting_decision (other people's requests) |
| `staffMessages` | `staff-message.view.all` | open · critical |
| `maintenance` | `maintenance.view` | due_next_7_days · overdue (preventive), `dueByDay` |
| `performance` | `report.view.all` or `.view.scoped` | 30-day `kpis` (SLA %, average resolution hours, reopen %, preventive on-time %), `criticalEscalations` |
| `myLeave` | `leave.request` | pending, `next` approved leave |
| `announcements` | `announcement.view` | unacknowledged (addressed to me), 3 latest live |
| `emergencyContacts` | `emergency-contact.view` | 6 active contacts |

Beyond the breakdowns and series above, charts are not part of the summary. Longer-range chart widgets load `/reports/*` on their own, for example `/reports/complaints?groupBy=day` for the 30-day trend.

List filters that dashboard tiles rely on (they are part of the list contract too):

| List | Filters |
| --- | --- |
| complaints | `mine`, `shared`, `feedback=missing\|given`, `overdue`, `escalated` |
| work-orders | `mine`, `dueOn`, `dueFrom`, `dueTo`, `overdue`, `source` |
| attendance | `date`, `checkedIn` |
| leave-requests | `mine=true\|false`, `activeOn` |
| rosters | `needsReplacement` |
| announcements | `live`, `unacknowledged` |
| incidents | `open`, `severity` |

Date-only `from`/`to` values mean society-local days.

---

## 6. Notifications

The server stores a **type code plus params**, never a rendered sentence:

```json
{ "type": "complaint.accepted", "params": { "referenceNo": "CMP-2026-00042", "title": "…" },
  "entityType": "complaint", "entityId": "…", "priority": "normal", "readAt": null }
```

The frontend translates `notifications.<type>` with i18n interpolation, and opens `entityType`/`entityId` when the notification is clicked. Type codes are grouped by prefix:

- `complaint.*`
- `work_order.*`
- `leave.*`
- `roster.*`
- `announcement.*`
- `incident.*`
- `staff_message.*`

---

## 7. Notes for the real backend

- Keep the paths, envelopes, status codes, `allowedActions`, the 404-for-out-of-scope rule and the notification shape exactly as they are here.
- JWT: access tokens last about 1 hour and refresh tokens about 7 days, with rotation. The mock server's tokens are JWT-shaped but unsigned (`mock-signature`), so the frontend must never decode them for authorization decisions.
- Every record carries `societyId`. The real backend scopes every query by the caller's society.
- Background jobs (maintenance generation, SLA escalation, work-order reminders) run on a schedule on the server. The client never triggers them, except through the admin-only `/jobs/run`.
