# Leave Encashment — Mobile API Handover Guide

**Base URL:** `/api`  
**Auth:** `Authorization: Bearer <JWT>`  
**Response convention:** Every endpoint returns JSON `{ status: boolean, data?: ..., message?: string }`. Business validation errors can return HTTP `200` with `{ status: false, message: "..." }` — the mobile app must check **both** HTTP status and `body.status === true`.

---

## 1. Workflow Statuses (`workflowStatus` & `workflowLabel`)

| `workflowStatus` | `workflowLabel` | Meaning |
|---|---|---|
| `submitted` | Submitted | Employee created the request; HR Admin has not started review yet |
| `pending_hr_admin` | Pending at HR Admin | HR Admin started review (`start-review`) |
| `pending_ceo` | Pending at CEO | HR Admin approved; waiting for CEO final approval |
| `completed` | Completed | CEO approved (or auto-approved); leave balance deducted & included in payroll |
| `rejected` | Rejected | Rejected by HR Admin or CEO (workflow stopped; `rejectionReason` populated) |
| `cancelled` | Cancelled | Cancelled by employee before HR Admin decision |

---

## 2. Permissions Needed

| Role | Permissions |
|---|---|
| **Employee** | `hr.leave-encashment.request` |
| **HR Admin** | `hr.leave-encashment.approve`, `hr.leave-encashment.read` |
| **CEO** | `hr.leave-encashment.approve`, `hr.leave-encashment.read` |

---

## 3. Employee Self-Service Endpoints

### 3.1 Get Eligibility & Leave Balances
`GET /api/leave-encashments/my/eligibility`

Returns employee salary rates (`perDayAmount = grossSalary * 12 / 365`) and leave types with live available encashment balances (`availableForEncashment = remainingLeaves - pendingEncashmentLeaves`).

```json
{
  "status": true,
  "data": {
    "employeeId": "emp-uuid",
    "employeeCode": "IVAR-001",
    "employeeName": "Ali Khan",
    "grossSalary": 100000,
    "annualSalary": 1200000,
    "perDayAmount": 3287.67,
    "leaveBalances": [
      {
        "leaveTypeId": "lt-uuid",
        "leaveTypeName": "Annual Leave",
        "totalLeaves": 20,
        "usedLeaves": 4,
        "encashedLeaves": 2,
        "pendingEncashmentLeaves": 1,
        "remainingLeaves": 14,
        "availableForEncashment": 13,
        "estimatedAmount": 42739.71
      }
    ]
  }
}
```

### 3.2 Submit Encashment Request
`POST /api/leave-encashments/my`

Amount is calculated on the server.

**Request:**
```json
{
  "leaveTypeId": "lt-uuid",
  "days": 5,
  "note": "Need cash for family expense"
}
```

### 3.3 List My Requests
`GET /api/leave-encashments/my?workflowStatus=pending_ceo&page=1&limit=20`

`workflowStatus` is optional. Returns paginated `{ status: true, data: [...], meta: { page, limit, total, totalPages } }`.

### 3.4 Get Request Detail & Remarks Timeline
`GET /api/leave-encashments/my/:id`

```json
{
  "status": true,
  "data": {
    "id": "enc-uuid",
    "workflowStatus": "pending_ceo",
    "workflowLabel": "Pending at CEO",
    "leaveTypeId": "lt-uuid",
    "leaveTypeName": "Annual Leave",
    "days": 5,
    "grossSalary": 100000,
    "perDayAmount": 3287.67,
    "amount": 16438.36,
    "note": "Need cash for family expense",
    "paymentMonth": "03",
    "paymentYear": "2027",
    "paymentMonthYear": "2027-03",
    "currentApprover": {
      "userId": "ceo-user-uuid",
      "level": 2,
      "name": "Ahmed CEO",
      "role": "CEO"
    },
    "canCancel": false,
    "rejectionReason": null,
    "timeline": [
      {
        "id": "act-1",
        "action": "submitted",
        "level": null,
        "actorName": "Ali Khan",
        "actorRole": "Employee",
        "remarks": "Need cash for family expense",
        "details": null,
        "at": "2026-12-24T10:00:00.000Z"
      },
      {
        "id": "act-2",
        "action": "approved",
        "level": 1,
        "actorName": "Sara HR",
        "actorRole": "HR Admin",
        "remarks": "Balance verified",
        "details": {
          "before": { "days": 5, "amount": 16438.36, "paymentMonthYear": "2027-01" },
          "after": { "days": 5, "amount": 16438.36, "paymentMonthYear": "2027-03" }
        },
        "at": "2026-12-24T12:10:00.000Z"
      }
    ]
  }
}
```

### 3.5 Cancel Request
`POST /api/leave-encashments/my/:id/cancel`

Allowed only while `workflowStatus` is `submitted` or `pending_hr_admin` (before HR Admin approves/rejects).

**Request:** `{ "remarks": "Applied by mistake" }` (optional)

---

## 4. Approver Endpoints (HR Admin & CEO)

### 4.1 List Pending Approvals
`GET /api/leave-encashments/approvals/pending?page=1&limit=20`

Returns requests currently awaiting the logged-in user, including `myLevel` (`1` or `2`) and `employeeBalance` snapshot (`totalLeaves`, `usedLeaves`, `encashedLeaves`, `pendingEncashmentLeaves`, `remainingLeaves`, `availableForEncashment`).

### 4.2 List Approval History
`GET /api/leave-encashments/approvals/history?page=1&limit=20`

### 4.3 Start Review (HR Admin optional step)
`POST /api/leave-encashments/:id/start-review`

Moves request from `submitted` → `pending_hr_admin` and notifies the employee.

### 4.4 Approve
`POST /api/leave-encashments/:id/approve`

**Request:**
```json
{
  "remarks": "Balance verified",
  "paymentMonth": "03",
  "paymentYear": "2027",
  "days": 4,
  "amount": 13150.68
}
```
- `paymentMonth` (`"01"`–`"12"`) and `paymentYear` (`"YYYY"`) are **required** when HR Admin (Level 1) approves a mobile request.
- `days` and `amount` are optional overrides; edits are recorded in `timeline[].details`.

### 4.5 Reject
`POST /api/leave-encashments/:id/reject`

**Request:**
```json
{
  "remarks": "Insufficient project coverage"
}
```
- `remarks` (or `rejectionReason`) is **mandatory**.

---

## 5. Push Notifications (FCM)

1. Register device token on login: `POST /api/notifications/fcm-token` with `{ token, platform, deviceId, deviceName }`.
2. Unregister on logout: `DELETE /api/notifications/fcm-token`.
3. Encashment notifications use `category: "leave-encashment"`, `entityType: "LeaveEncashment"`, `entityId: "<encashmentId>"`, and `actionType`:
   - `leave-encashment.pending-approval` (`actionPayload: { encashmentId, level }`) -> open Approver Detail screen
   - `leave-encashment.view` (`actionPayload: { encashmentId }`) -> open Employee Detail / Timeline screen
