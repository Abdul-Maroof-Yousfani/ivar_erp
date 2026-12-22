# IVAR HRMS — Live Deployment & Policy Setup Guide

Code live karne ke baad HRMS UI mein tamam Working Policies, Holidays, Allowances, Leave Policy, aur Approval Flows isi order mein setup karein.

---

## Step 0: Deployment & Database Sync (Server Side)

Code deploy karne ke baad, server par backend aur frontend restart karne se pehle `nestjs_backend` mein Prisma client generate aur tenant database sync lazmi run karein:

```bash
cd nestjs_backend
npm run prisma:tenant:generate
npm run prisma:tenant:push
```

Uske baad dono `nestjs_backend` aur `frontend` rebuild/restart karein.

---

## Step 1: Working Hours / Shift Policies Banayein

**Route:** `/hr/working-hours/create`

Kul **5 shifts** banani hain (**3 Office Shifts** aur **2 Shop Shifts**).

### A. Office Shift 1 (9:00 AM – 5:00 PM) — *8 Hours*
- **Working Hours Policy Name:** `Office Shift 1 (9:00 AM - 5:00 PM)`
- **Default Start Working Hours:** `09:00 AM`
- **Default End Working Hours:** `05:00 PM`
- **Default Start / End Break Time:** *(optional — agar break track karni ho)*
- **Arrival Half-Day Time:** `12:00 PM` *(12:00 PM ke baad arrival automatically Half Day mark hogi)*
- **Late Start Time:** e.g. `09:15 AM` *(grace cutoff — iske baad arrival Late count hogi; exact 09:00 AM par late lagane ke liye blank chhorein)*
- **Day-wise Overrides:** Apne weekly off day (e.g. Sunday Off Day) aur Saturday timing (agar half/off ho) configure karein
- **Deductions For Late/Half/Short-Day:**
  - **Late / Shortfall Deduction Type:** `1 Day Salary Every 3 Lates`
  - **Apply Deduction After (Number of Lates):**
    - *Document rule (1st late par Attendance Allowance forfeit, 3rd late par Warning Letter, 4th late par 1 day salary deduction):* **`After 1 Late`** select karein *(4th, 7th, 10th... par 1 day salary deduct hogi)*
    - *Ya agar 3rd, 6th, 9th late par hi 1 day salary deduct karni ho:* **`None (Count from 1st Late)`** select karein
  - **Deduction Percent (Per 3 Lates):** `100` *(100 = 1 full day salary; 3rd late par auto HRMS Warning Letter + Firebase push bhi isi setting par trigger hota hai)*
  - **Half-Day Deduction Type:** `Deduct as Percentage`
  - **Apply Deduction After (Number of Half-Days):** `None (From 1st Half-Day)`
  - **Deduction Percent (Half-Day):** `50`
- **Overtime Rates:**
  - **Overtime Rate:** e.g. `x1` / `x1.5` / `x2` *(agar regular OT nahi dena to `None` ya blank chhorein — blank/None par OT count nahi hoga)*
  - **Gazzeted Overtime Rate:** e.g. `x2` *(holiday/off-day OT ke liye; blank/None par count nahi hoga)*
  - **Overtime Starts At:** `06:00 PM` *(8-hour shift ke end ke 1 hour baad; blank par regular OT count nahi hoga)*

---

### B. Office Shift 2 (10:00 AM – 6:00 PM) — *8 Hours*
- **Working Hours Policy Name:** `Office Shift 2 (10:00 AM - 6:00 PM)`
- **Default Start Working Hours:** `10:00 AM`
- **Default End Working Hours:** `06:00 PM`
- **Arrival Half-Day Time:** `12:00 PM`
- **Late Start Time:** e.g. `10:15 AM` *(ya grace mutabiq)*
- **Deductions For Late/Half/Short-Day:** Same as **Office Shift 1** (`1 Day Salary Every 3 Lates`, `100`, Half-Day `Deduct as Percentage`, `None (From 1st Half-Day)`, `50`)
- **Overtime Rates:**
  - **Overtime Rate:** e.g. `x1` / `x1.5` *(ya `None`)*
  - **Gazzeted Overtime Rate:** e.g. `x2` *(ya `None`)*
  - **Overtime Starts At:** `07:00 PM` *(8-hour shift ke end ke 1 hour baad)*

---

### C. Office Shift 3 (10:00 AM – 7:00 PM) — *9 Hours*
- **Working Hours Policy Name:** `Office Shift 3 (10:00 AM - 7:00 PM)`
- **Default Start Working Hours:** `10:00 AM`
- **Default End Working Hours:** `07:00 PM`
- **Arrival Half-Day Time:** `12:00 PM`
- **Late Start Time:** e.g. `10:15 AM` *(ya grace mutabiq)*
- **Deductions For Late/Half/Short-Day:** Same as **Office Shift 1** (`1 Day Salary Every 3 Lates`, `100`, Half-Day `Deduct as Percentage`, `None (From 1st Half-Day)`, `50`)
- **Overtime Rates:**
  - **Overtime Rate:** e.g. `x1` / `x1.5` *(ya `None`)*
  - **Gazzeted Overtime Rate:** e.g. `x2` *(ya `None`)*
  - **Overtime Starts At:** `07:00 PM` *(9-hour shift par shift end hote hi OT shuru)*

---

### D. Shop Shift 1 (12:00 PM – 9:00 PM) — *9 Hours*
- **Working Hours Policy Name:** `Shop Shift 1 (12:00 PM - 9:00 PM)`
- **Default Start Working Hours:** `12:00 PM`
- **Default End Working Hours:** `09:00 PM`
- **Arrival Half-Day Time:** **Blank chhorein** *(ya shop policy ke hisab se afternoon cutoff e.g. `04:00 PM` rakhein — yahan `12:00 PM` na dalein warna 12:01 PM aane wale sab Half Day ho jayenge)*
- **Late Start Time:** Optional *(ya shop ke mutabiq)*
- **Deductions For Late/Half/Short-Day:**
  - **Late / Shortfall Deduction Type:** **`Monthly Working Hours Shortfall`**
  - **Required Monthly Hours (Optional):** Blank chhorein *(Auto: Daily Shift Hours × Working Days, holidays/off-days/paid leaves/absents adjust karke)* **YA** fixed monthly hours (e.g. `234`) enter karein. Ismein 3 lates par 1 day salary nahi kategi — sirf kam working hours ke hisab se salary deduct hogi.
- **Overtime Rates:**
  - **Overtime Rate:** e.g. `x1` / `x1.5` *(month-end par agar `workedHours > requiredMonthlyHours` hon to extra hours isi rate par shift ke hourly rate se OT count honge; `None` chhorne par regular OT count nahi hoga)*
  - **Gazzeted Overtime Rate:** e.g. `x2` *(holiday/off-day OT ke liye; blank/None par count nahi hoga)*
  - **Overtime Starts At:** *(Shop `Monthly Working Hours Shortfall` policies par optional — normal working days ka OT month-end total hours surplus se auto-calculate hota hai)*

---

### E. Shop Shift 2 (1:00 PM – 11:00 PM) — *9 Hours Working*
- **Working Hours Policy Name:** `Shop Shift 2 (1:00 PM - 11:00 PM)`
- **Default Start Working Hours:** `01:00 PM`
- **Default End Working Hours:** `11:00 PM`
- **Default Start / End Break Time:** *(Agar net working hours 9 hours rakhne hain to 1 hour break set karein, e.g. `05:00 PM` – `06:00 PM`)*
- **Arrival Half-Day Time:** Blank chhorein *(ya shop ke mutabiq late afternoon cutoff)*
- **Deductions For Late/Half/Short-Day:**
  - **Late / Shortfall Deduction Type:** **`Monthly Working Hours Shortfall`**
  - **Required Monthly Hours (Optional):** Blank *(Auto)* ya fixed hours
- **Overtime Rates:**
  - **Overtime Rate:** e.g. `x1` / `x1.5` *(month-end surplus hours par shift hourly rate ke mutabiq OT; `None` par count nahi hoga)*
  - **Gazzeted Overtime Rate:** e.g. `x2` *(holiday/off-day OT ke liye; blank/None par count nahi hoga)*
  - **Overtime Starts At:** *(Shop `Monthly Working Hours Shortfall` policies par optional — normal working days ka OT month-end total hours surplus se auto-calculate hota hai)*

---

### Shift Policies Employees Ko Assign Karein
**Route:** `/hr/working-hours/assign-policy`
- Har department / employee ko uski mutabiq shift policy assign karein.

---

## Step 2: Public Holidays Add Karein

**Route:** `/hr/holidays/add`

- Poore saal ki Federal Government public holidays (Eid, 23 March, 14 August, 25 December, waghera) add karein.
- Yeh holidays paid rahengi aur in dinon par kaam karne wale employees par `Gazzeted Overtime Rate` apply hoga.

---

## Step 3: Allowances Banayein aur Assign Karein

### A. Allowance Heads Create Karein
**Route:** `/master/allowance-head/add`

1. **Attendance Allowance**
   - **Allowance Head Name:** `Attendance Allowance` *(exact naam rakhein taake 1st late par automatic forfeit trigger ho)*
   - **Calculation Type:** `Amount` (ya `Percent`)
   - **Amount:** Default fixed amount enter karein *(e.g. `2000` — assign karte waqt adjust ho sakta hai)*

2. **Fuel Allowance (Salary Slab Based)**
   - **Allowance Head Name:** `Fuel Allowance`
   - **Calculation Type:** **`Salary Slab`**
   - **Salary Range Slabs:**
     | Slab | Min Salary | Max Salary | Allowance Amount |
     | :--- | :--- | :--- | :--- |
     | Slab 1 | `0` | `30000` | `1500` |
     | Slab 2 | `30001` | `50000` | `2500` |
     | Slab 3 | `50001` | *(khali / blank chhorein)* | `3000` |

### B. Employees Ko Allowances Assign Karein
**Route:** `/hr/payroll-setup/allowance/create`

1. **Attendance Allowance Assign:**
   - Allowance Type: `Attendance Allowance`
   - Category: `Recurring`
   - Payment Method: `Pay with Salary`
   - Eligible employees select karein aur Submit karein.
   - *(Note: Mahine mein 1 bhi late count hone par Payroll mein Attendance Allowance automatically `0 (Forfeited)` ho jayegi.)*

2. **Fuel Allowance Assign:**
   - Allowance Type: `Fuel Allowance`
   - Category: `Recurring`
   - Payment Method: `Pay with Salary`
   - Eligible employees select karke **Search/Add** dabayein — har employee ki basic salary ke mutabiq `1500`, `2500`, ya `3000` khud calculate ho kar table mein aa jayegi → **Submit** karein.

---

## Step 4: Leave Types aur Leave Policy Setup Karein

1. **Leave Type Create Karein:**
   - **Route:** `/master/leave-types/add`
   - e.g. `Annual Leave` create karein (agar pehle se nahi bana hua).

2. **Leave Policy Create Karein (15 Leaves/Year):**
   - **Route:** `/master/leaves-policy/add`
   - **Leaves Policy Name:** `IVAR Annual Leave Policy (15 Days)`
   - **Policy Date from / Policy Date till:** Policy validity dates select karein
   - **Full Day / Half Day / Short Leave Deduction Rate:** Required options select karein
   - **Leaves Type:** `Annual Leave`
   - **No. of Leaves:** `15`
   - Save karne ke baad employees ko yeh Leave Policy assign karein (`/hr/employee/list` / edit employee).
   - *(Leave encashment ke liye `/hr/payroll-setup/leave-encashment/create` maujood hai.)*

---

## Step 5: Leave Approval Flow (By Duration) Configure Karein

**Route:** `/hr/request-forwarding?type=leave-application` *(ya `/hr/request-forwarding` par **Leave Application** tab)*

- **Approval Flow:** **`By Leave Duration`** select karein.
- **Leave Duration Rules** mein **Add Rule** click karke yeh 3 rules add karein:

| Rule | Min Days | Max Days | Approver Type |
| :--- | :--- | :--- | :--- |
| Rule 1 | `1` | `1` | **Reporting Manager** |
| Rule 2 | `2` | `2` | **Department Head (HOD)** |
| Rule 3 | `3` | *(khali / Unlimited)* | **Admin** |

- **Save Configuration** par click karein.

---

## Step 6: Employee Profiles Final Verification

**Route:** `/hr/employee/list`

Har active employee par yeh fields check kar lein:
1. **Basic Salary (`employeeSalary`):** Filled ho *(Fuel Allowance slabs, Attendance deductions, aur Overtime rate calculation ke liye zaroori)*.
2. **User Account Linked (`/hr/employee/user-account`):** Linked ho taake employee ko 3-Late HRMS notice aur leave notifications mil sakein.
3. **Reporting Manager & Department / HOD:** Properly set hon taake Duration-Based Leave Approval sahi person ke paas forward ho.
4. **Working Hours Policy & Leaves Policy:** Assigned hon.
5. **Overtime Applicable:** Jin employees ko overtime milna hai unpar enabled ho.
