# IVAR ERP – Loan Request Module & Mobile API Documentation

Complete guide covering how the **Dynamic Loan Request Workflow** works end-to-end, company policy rules, permissions, push notifications, and all API endpoints for **Mobile App (Employee / Approver / Accounts)** and **Web Portal**.

- **OpenAPI / Swagger JSON:** [`loan-request-swagger.json`](./loan-request-swagger.json)
- **Standalone Swagger UI:** [`loan-request-swagger.html`](./loan-request-swagger.html)
- **Backend Module:** `nestjs_backend/src/loan-request/`

---

## 1. How the Module Works (End-to-End Flow)

```mermaid
flowchart TD
    CFG["1. HR Configures Request Forwarding<br/>(Multi-Level: Level 1 HOD -> Level 2 HR Admin -> Level 3 CEO)"] --> EMP["2. Employee Submits Loan Request<br/>(Policy Check + Snapshot Steps Created)<br/>Status: Pending at HOD"]
    EMP --> CXL["Employee Cancels<br/>(Only before Level 1 acts)<br/>Status: Cancelled"]
    EMP --> L1["3. Level 1 Approver (HOD)<br/>Mandatory Remarks"]
    L1 -- Approve --> L2["4. Level 2 Approver (HR Admin)<br/>Remarks + Can Adjust Terms<br/>Status: Pending at HR Admin"]
    L1 -- Reject --> R1["Rejected by HOD<br/>(Flow Stops)"]
    L2 -- Approve --> L3["5. Level 3 Approver (CEO)<br/>Remarks + Can Adjust Terms<br/>Status: Pending at CEO"]
    L2 -- Reject --> R2["Rejected by HR Admin<br/>(Flow Stops)"]
    L3 -- Approve --> PROC["6. Processing (Accounts)<br/>Status: In process"]
    L3 -- Reject --> R3["Rejected by CEO<br/>(Flow Stops)"]
    PROC -- Disburse (Mode + Ref + Remarks) --> COMP["7. Completed (Loan Issued)<br/>Status: Completed -> Payroll Deducts Installments"]
```

### Key Architectural Concepts

1. **Dynamic Approval Chain (No Hard-Coded Levels):**
   - Configured in **HR → Request Forwarding → Loan** (`RequestForwardingConfiguration` where `requestType = 'loan'`).
   - Supports unlimited levels. Each level has:
     - `level` (`1, 2, 3...`)
     - `label` (e.g., `"HOD"`, `"HR Admin"`, `"CEO"` — shown in timeline and status badges)
     - `approverType`: `department-head` (auto/specific), `sub-department-head`, `reporting-manager`, `specific-employee`, `role` (any active user with that role), or `admin`
     - `canAdjust` (`true/false`): allows that approver to adjust `amount`, `numberOfInstallments`, or `repaymentStartMonthYear` while approving.
   - **Snapshot on Submit:** When a loan is submitted, rows are created in `LoanRequestApprovalStep`. Changing Request Forwarding later does **not** break in-flight requests.
   - **Auto-Skip:** If the assigned approver is the requesting employee themselves (or already approved an earlier level), that step is marked `skipped` automatically.
   - **Unresolved Approver Guard:** If a required approver (e.g. Department Head) is not configured, submission is blocked with a clear error message.

2. **Enforced Company Loan Policy:**
   - **Probation Check:** Employee must be `active`, `employmentStatus` must not be `Probation`, and if `probationExpiryDate` is set it must be `<= today`.
   - **Max Loan Amount:** `2 ×` employee's effective salary (latest active `Increment.salary` or `Employee.employeeSalary`).
   - **Max Tenure:** `1` to `6` monthly installments (`numberOfInstallments` is required).
   - **Single Active Loan Rule:** Blocked if the employee already has any `pending`, `approved` (`In process`), or `disbursed` loan with `remainingBalance > 0`.
   - **Uniform Across All Loan Types:** Applied to all active Loan Types.

3. **Workflow Statuses vs Internal DB Status:**

| `workflowStatus` | `workflowLabel` (Shown to User) | Internal `LoanRequest.status` | Notes |
|---|---|---|---|
| `pending` | `Pending at {step.label}` (e.g., `Pending at HOD`) | `pending` | Waiting on `currentLevel` |
| `in_process` | `In process` | `approved` | All approval steps done; waiting for Accounts payout |
| `completed` | `Completed` | `disbursed` / `completed` | Loan issued; payroll deducts monthly installments |
| `rejected` | `Rejected by {step.label}` | `rejected` | Stopped immediately at `rejectedAtLevel` |
| `cancelled` | `Cancelled` | `cancelled` | Withdrawn by employee before Level 1 acted |

4. **Mandatory Remarks, Timeline & Edit Lock:**
   - Every approve, reject, and disburse call requires `remarks` (minimum 3 characters).
   - Every event (`submitted`, `approved`, `rejected`, `skipped`, `adjusted`, `reassigned`, `disbursed`, `cancelled`) is saved in `LoanRequestAction` with actor name, actor role, remarks, timestamp, and before/after adjustment diff.
   - Once Level 1 takes action, `PUT` (edit), `DELETE`, and employee `/cancel` are locked (`canEdit = false`, `canCancel = false`).

5. **Payroll Integration:**
   - Once disbursed (`status = 'disbursed'`), payroll automatically deducts `amount / numberOfInstallments` starting from `repaymentStartMonthYear`.
   - If `paymentMode` is `bank`, `cash`, or `cheque`, payroll skips adding `loanDisbursement` to salary so the employee is not paid twice. Only `paymentMode = 'payroll'` adds disbursement into that month's salary.
   - Per-loan `paidAmount` and `remainingBalance` are computed from confirmed payroll deductions matching that loan's repayment window.

---

## 2. Permissions

| Permission | Assigned To | Purpose |
|---|---|---|
| `hr.loan-request.request` | Employee (and HOD/Manager roles) | Submit/view/cancel own requests (`/my/*`) AND approve/reject steps specifically assigned to them |
| `hr.loan-request.approve` | HR Admin / Admin | Global view, approval override, step reassignment |
| `hr.loan-request.disburse` | Accounts | View payout queue & mark loans disbursed (`In process → Completed`) |
| `hr.loan-request.read` / `create` / `update` / `delete` | HR Staff (Web) | On-behalf web entry & list/report access |

> **Important:** HODs do **not** need global `hr.loan-request.approve`. They only need `hr.loan-request.request`; the backend checks `approverUserId === req.user.userId` (or matching `approverRoleId`) on the current pending step.

---

## 3. Common API Rules

- **Base URL:** `https://<host>/api` (e.g. `http://localhost:5000/api`)
- **Headers:**
  ```http
  Authorization: Bearer <accessToken>
  Content-Type: application/json
  ```
- **Standard Response Envelope:**
  ```json
  {
    "status": true,
    "message": "Optional message",
    "data": {}
  }
  ```

---

## 4. Employee Mobile APIs (`/my`)

### 4.1 Get Eligibility & Form Data
- **Endpoint:** `GET /api/loan-requests/my/form-data`
- **Permission:** `hr.loan-request.request` (or `hr.loan-request.create`)
- **Use on Mobile:** Call when opening the "Apply for Loan" screen to show max eligible amount, max installments (`6`), probation/active-loan eligibility status, active loan types, and approval chain preview.

**Sample Response (`200`):**
```json
{
  "status": true,
  "data": {
    "employee": {
      "id": "emp-uuid",
      "employeeId": "EMP-042",
      "employeeName": "Ali Khan",
      "department": { "id": "dept-1", "name": "Engineering" },
      "subDepartment": null
    },
    "eligibility": {
      "eligible": true,
      "reasons": [],
      "salary": 100000,
      "maxLoanAmount": 200000,
      "maxInstallments": 6,
      "probationCompleted": true,
      "employmentStatus": "Permanent",
      "probationExpiryDate": "2026-01-15T00:00:00.000Z",
      "activeLoan": null
    },
    "loanTypes": [
      { "id": "lt-1", "name": "Personal Loan" },
      { "id": "lt-2", "name": "Medical Loan" }
    ],
    "defaultRepaymentStartMonthYear": "2027-01",
    "approvalChainPreview": [
      { "level": 1, "label": "HOD" },
      { "level": 2, "label": "HR Admin" },
      { "level": 3, "label": "CEO" }
    ]
  }
}
```

---

### 4.2 Submit Loan Request
- **Endpoint:** `POST /api/loan-requests/my`
- **Permission:** `hr.loan-request.request` (or `hr.loan-request.create`)

**Request Body:**
```json
{
  "loanTypeId": "lt-1",
  "amount": 150000,
  "numberOfInstallments": 6,
  "repaymentStartMonthYear": "2027-01",
  "reason": "Family medical expenses",
  "additionalDetails": "Hospitalization bill attached"
}
```
> `repaymentStartMonthYear` is optional (defaults to next month `YYYY-MM`). `employeeId` is never accepted from client — always resolved from JWT.

**Sample Response (`201`):**
```json
{
  "status": true,
  "message": "Loan request submitted successfully",
  "data": {
    "id": "loan-uuid",
    "workflowStatus": "pending",
    "workflowLabel": "Pending at HOD",
    "amount": 150000,
    "requestedAmount": 150000,
    "numberOfInstallments": 6,
    "installmentAmount": 25000,
    "repaymentStartMonthYear": "2027-01",
    "source": "mobile",
    "canCancel": true,
    "currentStep": {
      "level": 1,
      "label": "HOD",
      "approverType": "department-head",
      "canAdjust": false,
      "assignee": "Bilal Shah"
    },
    "timeline": [
      {
        "key": "submitted",
        "level": null,
        "title": "Submitted",
        "state": "done",
        "actor": { "name": "Ali Khan", "role": "Employee" },
        "remarks": "Family medical expenses",
        "at": "2026-12-29T12:00:00.000Z"
      },
      {
        "key": "level_1",
        "level": 1,
        "title": "HOD",
        "state": "current",
        "assignee": { "name": "Bilal Shah", "role": "HOD" }
      },
      { "key": "level_2", "level": 2, "title": "HR Admin", "state": "upcoming" },
      { "key": "level_3", "level": 3, "title": "CEO", "state": "upcoming" },
      { "key": "processing", "level": null, "title": "Processing", "state": "upcoming" },
      { "key": "completed", "level": null, "title": "Completed", "state": "upcoming" }
    ]
  }
}
```

---

### 4.3 List My Loan Requests
- **Endpoint:** `GET /api/loan-requests/my`
- **Query Params:** `workflowStatus` (`pending` | `in_process` | `completed` | `rejected` | `cancelled`), `page` (default `1`), `limit` (default `20`, max `100`)
- **Returns:** `{ status: true, data: { items: [...], meta: { page, limit, total, totalPages } } }`

---

### 4.4 Get My Loan Request Detail + Timeline
- **Endpoint:** `GET /api/loan-requests/my/:id`
- **Use on Mobile:** Renders the tracking timeline:
  - `state === "done"` → ✓ (green)
  - `state === "current"` → ⏳ (amber/active)
  - `state === "rejected"` → ✗ (red)
  - `state === "skipped"` → Auto-skipped badge
  - `state === "upcoming"` / `"cancelled"` → Grey / struck-through
  - Show `actor.name`, `actor.role`, `remarks`, `at`, and `adjustments` (if an approver changed amount/installments/month) under each step.

---

### 4.5 Cancel My Loan Request
- **Endpoint:** `POST /api/loan-requests/my/:id/cancel`
- **Body (Optional):** `{ "remarks": "No longer needed" }`
- **Rule:** Allowed only while `canCancel === true` (before Level 1 acts).

---

## 5. Approver APIs (HOD / HR Admin / CEO / Dynamic Role)

Permission required: `hr.loan-request.request` **or** `hr.loan-request.approve`.

### 5.1 Pending Approvals Queue
- **Endpoint:** `GET /api/loan-requests/approvals/pending?page=1&limit=20`
- **Behavior:** Returns only requests whose current pending step matches `userId` or `roleId`.

### 5.2 Approval History
- **Endpoint:** `GET /api/loan-requests/approvals/history?page=1&limit=20`
- **Behavior:** Returns requests where the authenticated user has previously approved or rejected.

### 5.3 Approver Detail (with Employee Context)
- **Endpoint:** `GET /api/loan-requests/approvals/:id`
- **Behavior:** Returns full `timeline`, `canAct` boolean, `currentStep.canAdjust`, and `employeeContext` (`salary`, `maxLoanAmount`, `maxInstallments`, `employmentStatus`, `probationCompleted`, `previousLoans`).

### 5.4 Approve Request
- **Endpoint:** `POST /api/loan-requests/:id/approve` *(legacy alias: `POST /api/loan-requests/:id/approve-level/:level`)*
- **Body (`remarks` mandatory, min 3 chars; adjustment fields optional and allowed only when `currentStep.canAdjust === true` or user is Admin):**
```json
{
  "remarks": "Verified salary and tenure. Approved for 5 months.",
  "amount": 120000,
  "numberOfInstallments": 5,
  "repaymentStartMonthYear": "2027-02"
}
```
> Adjusted values are automatically re-checked against policy limits (`amount <= 2 × salary`, `1 <= numberOfInstallments <= 6`).

### 5.5 Reject Request
- **Endpoint:** `POST /api/loan-requests/:id/reject` *(legacy alias: `POST /api/loan-requests/:id/reject-level/:level`)*
- **Body (`remarks` mandatory, min 3 chars):**
```json
{
  "remarks": "Requested amount exceeds department quota for this quarter."
}
```
> Rejecting immediately stops the workflow, marks remaining steps `cancelled`, sets `workflowLabel = "Rejected by {step.label}"`, and notifies the employee.

---

## 6. Accounts Processing APIs (`In process → Completed`)

Permission required: `hr.loan-request.disburse` (or `hr.loan-request.approve`).

### 6.1 Pending Payout Queue
- **Endpoint:** `GET /api/loan-requests/processing/pending?page=1&limit=20`
- **Behavior:** Lists loans approved by all levels (`status = 'approved'`, `workflowStatus = 'in_process'`).

### 6.2 Disburse / Issue Loan
- **Endpoint:** `POST /api/loan-requests/:id/disburse`
- **Request Body:**
```json
{
  "disbursedAt": "2027-01-05",
  "paymentMode": "bank",
  "paymentReference": "TRX-2027-001",
  "remarks": "Transferred via HBL corporate account"
}
```
> `paymentMode`: `bank` | `cash` | `cheque` | `payroll`. Transitions loan to `Completed`, records payout details, marks Accounts notifications read, and notifies the employee.

---

## 7. Web Portal & Admin APIs

| Method | Endpoint | Permission | Purpose |
|---|---|---|---|
| `GET` | `/api/loan-requests` | `read` / `approve` | List loans (admins see all; others see created/own/assigned). Supports `workflowStatus` filter |
| `GET` | `/api/loan-requests/:id` | `read` / `approve` | Loan detail + full `timeline` |
| `POST` | `/api/loan-requests` | `create` | Create loan on behalf of employee (same policy + workflow applied) |
| `PUT` | `/api/loan-requests/:id` | `update` | Update loan (blocked once Level 1 acts) |
| `DELETE` | `/api/loan-requests/:id` | `delete` | Delete loan (blocked once Level 1 acts) |
| `POST` | `/api/loan-requests/:id/reassign` | `approve` | Admin reassigns a pending/waiting step (`{ level, approverUserId, remarks }`) |

---

## 8. Mobile Push Notifications (FCM)

1. Register FCM token on login: `POST /api/notifications/fcm-token`
   ```json
   { "token": "<fcm-token>", "platform": "android", "deviceId": "device-1", "deviceName": "Pixel 8" }
   ```
2. Unregister on logout: `DELETE /api/notifications/fcm-token?token=<fcm-token>`
3. List / read in-app notifications: `GET /api/notifications`, `PUT /api/notifications/:id/read`
4. **Push `data` payload for deep-linking:**
   ```json
   {
     "notificationId": "notif-uuid",
     "category": "loan-request",
     "entityType": "LoanRequest",
     "entityId": "loan-uuid"
   }
   ```
   - **Action Types sent:** `LOAN_SUBMITTED`, `LOAN_APPROVAL_REQUIRED`, `LOAN_STATUS_CHANGED`, `LOAN_READY_FOR_DISBURSEMENT`, `LOAN_DISBURSED`, `LOAN_REJECTED`, `LOAN_CANCELLED`.

---

## 9. Deployment & Configuration Checklist

1. Push Prisma schema to all tenant DBs: `cd nestjs_backend && npm run prisma:tenant:push`
2. Sync permissions (`hr.loan-request.request`, `hr.loan-request.disburse`): `bun scripts/update-permission.ts`
3. Backfill legacy loan requests: `bun scripts/backfill-loan-requests.ts`
4. Assign `hr.loan-request.request` to Employee role and `hr.loan-request.disburse` to Accounts role.
5. Configure **HR → Request Forwarding → Loan**:
   - Flow: `Multi Level`
   - Level 1: Label `HOD`, Approver `Department Head (Auto)`
   - Level 2: Label `HR Admin`, Approver `Role (HR Admin)` or `Specific Employee`, `Can Adjust Terms = ON`
   - Level 3: Label `CEO`, Approver `Specific Employee (CEO)`, `Can Adjust Terms = ON`
