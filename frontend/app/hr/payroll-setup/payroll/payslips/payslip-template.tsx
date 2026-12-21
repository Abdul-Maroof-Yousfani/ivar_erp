"use client";

import type React from "react";
import { format } from "date-fns";

export interface PayslipBreakupItem {
    id?: string;
    name?: string | null;
    amount?: number | string | null;
}

export interface PayslipOvertimeItem {
    id?: string;
    title?: string | null;
    weekdayHours?: number | string | null;
    holidayHours?: number | string | null;
    amount?: number | string | null;
}

export interface PayslipAttendanceBreakup {
    absent?: { count?: number | string; amount?: number | string };
    sandwichAbsent?: { count?: number | string; amount?: number | string };
    late?: { count?: number | string; chargeableCount?: number | string; amount?: number | string };
    halfDay?: { count?: number | string; amount?: number | string };
    shortDay?: { count?: number | string; amount?: number | string };
    shortHours?: { shortHours?: number | string; amount?: number | string };
    leave?: { count?: number | string; amount?: number | string };
}

export interface PayslipAttendanceSummary {
    totalDaysInMonth?: number;
    offDaysHolidays?: number;
    workingDays?: number;
    daysPresent?: number;
    absentDays?: number;
    paidLeaves?: number;
    lateArrivals?: number;
    dutyHoursPerDay?: number;
    absentShortHours?: number;
    overtimeHours?: number;
    warningLettersCount?: number;
}

export interface PayslipDetailData {
    id?: string;
    employeeId?: string;
    basicSalary?: number | string | null;
    totalAllowances?: number | string | null;
    totalDeductions?: number | string | null;
    attendanceDeduction?: number | string | null;
    loanDeduction?: number | string | null;
    loanDisbursement?: number | string | null;
    advanceSalaryDisbursement?: number | string | null;
    advanceSalaryDeduction?: number | string | null;
    eobiDeduction?: number | string | null;
    providentFundDeduction?: number | string | null;
    taxDeduction?: number | string | null;
    overtimeAmount?: number | string | null;
    bonusAmount?: number | string | null;
    leaveEncashmentAmount?: number | string | null;
    socialSecurityContributionAmount?: number | string | null;
    grossSalary?: number | string | null;
    netSalary?: number | string | null;
    paymentMode?: string | null;
    bankName?: string | null;
    bankCode?: string | null;
    accountNumber?: string | null;
    remarks?: string | null;
    overtimeRateMultiplier?: number | string | null;
    salaryBreakup?: PayslipBreakupItem[];
    allowanceBreakup?: PayslipBreakupItem[];
    deductionBreakup?: PayslipBreakupItem[];
    overtimeBreakup?: PayslipOvertimeItem[];
    attendanceBreakup?: PayslipAttendanceBreakup | null;
    attendanceSummary?: PayslipAttendanceSummary | null;
    payroll?: {
        month?: string;
        year?: string;
    } | null;
    employee?: {
        id?: string;
        employeeId?: string | null;
        employeeName?: string | null;
        fatherHusbandName?: string | null;
        cnicNumber?: string | null;
        contactNumber?: string | null;
        bankName?: string | null;
        accountNumber?: string | null;
        accountTitle?: string | null;
        department?: { name?: string | null } | null;
        subDepartment?: { name?: string | null } | null;
        designation?: { name?: string | null } | null;
        location?: { name?: string | null } | null;
        employmentStatus?: { status?: string | null } | null;
    } | null;
}

interface PayslipTemplateProps {
    data: PayslipDetailData;
}

function formatInt(value: number): string {
    const rounded = Math.round(Number(value) || 0);
    return rounded.toLocaleString("en-US", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
    });
}

function formatDec(value: number): string {
    const num = Number(value) || 0;
    return num.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
}

function formatQty(value: number): string {
    const num = Number(value) || 0;
    if (Math.abs(num - Math.round(num)) < 0.001) {
        return String(Math.round(num));
    }
    return num.toFixed(2);
}

function numberToWordsPKR(amount: number): string {
    const num = Math.round(Math.max(0, Number(amount) || 0));
    if (num === 0) return "Rupees Zero Only";

    const ones = [
        "",
        "One",
        "Two",
        "Three",
        "Four",
        "Five",
        "Six",
        "Seven",
        "Eight",
        "Nine",
        "Ten",
        "Eleven",
        "Twelve",
        "Thirteen",
        "Fourteen",
        "Fifteen",
        "Sixteen",
        "Seventeen",
        "Eighteen",
        "Nineteen",
    ];
    const tens = [
        "",
        "",
        "Twenty",
        "Thirty",
        "Forty",
        "Fifty",
        "Sixty",
        "Seventy",
        "Eighty",
        "Ninety",
    ];

    const convert = (n: number): string => {
        if (n < 20) return ones[n];
        if (n < 100) {
            return tens[Math.floor(n / 10)] + (n % 10 !== 0 ? " " + ones[n % 10] : "");
        }
        if (n < 1000) {
            return (
                ones[Math.floor(n / 100)] +
                " Hundred" +
                (n % 100 !== 0 ? " " + convert(n % 100) : "")
            );
        }
        if (n < 100000) {
            return (
                convert(Math.floor(n / 1000)) +
                " Thousand" +
                (n % 1000 !== 0 ? " " + convert(n % 1000) : "")
            );
        }
        if (n < 10000000) {
            return (
                convert(Math.floor(n / 100000)) +
                " Lakh" +
                (n % 100000 !== 0 ? " " + convert(n % 100000) : "")
            );
        }
        return (
            convert(Math.floor(n / 10000000)) +
            " Crore" +
            (n % 10000000 !== 0 ? " " + convert(n % 10000000) : "")
        );
    };

    return `Rupees ${convert(num)} Only`;
}

export function PayslipTemplate({ data }: PayslipTemplateProps) {
    const employee = data?.employee || {};
    const payroll = data?.payroll || {};
    const attendanceSummary = data?.attendanceSummary || {};
    const attBreakup = data?.attendanceBreakup || {};

    const monthNum = Number(payroll.month) || new Date().getMonth() + 1;
    const yearNum = Number(payroll.year) || new Date().getFullYear();
    const payPeriodDate = new Date(yearNum, monthNum - 1, 1);
    const payPeriodLabel = format(payPeriodDate, "MMMM yyyy");

    const totalDaysInMonth =
        Number(attendanceSummary.totalDaysInMonth) ||
        new Date(yearNum, monthNum, 0).getDate();
    const offDaysHolidays = Number(attendanceSummary.offDaysHolidays || 0);
    const workingDays =
        attendanceSummary.workingDays !== undefined
            ? Number(attendanceSummary.workingDays)
            : Math.max(0, totalDaysInMonth - offDaysHolidays);
    const daysPresent = Number(attendanceSummary.daysPresent || 0);
    const paidLeaves =
        attendanceSummary.paidLeaves !== undefined
            ? Number(attendanceSummary.paidLeaves)
            : Number(attBreakup?.leave?.count || 0);
    const absentDays =
        attendanceSummary.absentDays !== undefined
            ? Number(attendanceSummary.absentDays)
            : Number(attBreakup?.absent?.count || 0) +
              Number(attBreakup?.sandwichAbsent?.count || 0);
    const lateArrivals =
        attendanceSummary.lateArrivals !== undefined
            ? Number(attendanceSummary.lateArrivals)
            : Number(attBreakup?.late?.count || 0);
    const dutyHoursPerDay = Number(attendanceSummary.dutyHoursPerDay || 9);
    const absentShortHours =
        attendanceSummary.absentShortHours !== undefined
            ? Number(attendanceSummary.absentShortHours)
            : Number(attBreakup?.shortHours?.shortHours || 0);
    const overtimeBreakup = Array.isArray(data?.overtimeBreakup) ? data.overtimeBreakup : [];
    const overtimeHours =
        attendanceSummary.overtimeHours !== undefined
            ? Number(attendanceSummary.overtimeHours)
            : overtimeBreakup.reduce(
                  (sum: number, ot: PayslipOvertimeItem) =>
                      sum + Number(ot?.weekdayHours || 0) + Number(ot?.holidayHours || 0),
                  0
              );
    const warningLettersCount = Number(attendanceSummary.warningLettersCount || 0);

    // Map Earnings from salaryBreakup + allowanceBreakup + other earnings
    const salaryBreakup = Array.isArray(data?.salaryBreakup) ? data.salaryBreakup : [];
    const allowanceBreakup = Array.isArray(data?.allowanceBreakup) ? data.allowanceBreakup : [];
    const deductionBreakup = Array.isArray(data?.deductionBreakup) ? data.deductionBreakup : [];

    let basicFromBreakup = 0;
    let medicalFromSalary = 0;
    let conveyanceFromSalary = 0;
    let otherSalaryComponents = 0;

    for (const item of salaryBreakup) {
        const name = String(item?.name || "").trim();
        const amt = Number(item?.amount || 0);
        if (/basic|take\s*home/i.test(name)) {
            basicFromBreakup += amt;
        } else if (/medical/i.test(name)) {
            medicalFromSalary += amt;
        } else if (/conveyance/i.test(name)) {
            conveyanceFromSalary += amt;
        } else {
            otherSalaryComponents += amt;
        }
    }

    if (basicFromBreakup === 0 && salaryBreakup.length === 0) {
        basicFromBreakup = Number(data?.basicSalary || 0);
    } else if (
        basicFromBreakup === 0 &&
        Number(data?.basicSalary || 0) > 0 &&
        otherSalaryComponents >= Number(data?.basicSalary || 0)
    ) {
        basicFromBreakup = Number(data.basicSalary);
        otherSalaryComponents -= basicFromBreakup;
    }

    let medicalFromAllowance = 0;
    let conveyanceFromAllowance = 0;
    let commissionFromAllowance = 0;
    let otherAllowances = 0;

    for (const item of allowanceBreakup) {
        const name = String(item?.name || "").trim();
        const amt = Number(item?.amount || 0);
        if (/medical/i.test(name)) {
            medicalFromAllowance += amt;
        } else if (/conveyance/i.test(name)) {
            conveyanceFromAllowance += amt;
        } else if (/commission/i.test(name)) {
            commissionFromAllowance += amt;
        } else {
            otherAllowances += amt;
        }
    }

    const basicSalaryAmount = Math.round(basicFromBreakup);
    const medicalAllowanceAmount = Math.round(medicalFromSalary + medicalFromAllowance);
    const conveyanceAllowanceAmount = Math.round(conveyanceFromSalary + conveyanceFromAllowance);
    const overtimeAmount = Math.round(Number(data?.overtimeAmount || 0));
    const bonusAmount = Math.round(Number(data?.bonusAmount || 0));
    const salesCommissionAmount = Math.round(commissionFromAllowance);
    let arrearsOtherAmount = Math.round(
        otherSalaryComponents +
            otherAllowances +
            Number(data?.leaveEncashmentAmount || 0) +
            Number(data?.loanDisbursement || 0) +
            Number(data?.advanceSalaryDisbursement || 0)
    );

    // Map Deductions
    const totalAttendanceDeduction = Math.round(Number(data?.attendanceDeduction || 0));
    let absentDaysDeduction = Math.round(
        Number(attBreakup?.absent?.amount || 0) +
            Number(attBreakup?.sandwichAbsent?.amount || 0) +
            Number(attBreakup?.halfDay?.amount || 0) +
            Number(attBreakup?.shortDay?.amount || 0)
    );
    const absentHoursDeduction = Math.round(Number(attBreakup?.shortHours?.amount || 0));
    const lateComingDeduction = Math.round(Number(attBreakup?.late?.amount || 0));

    // Reconcile any rounding or manual override difference on attendanceDeduction
    const summedAttendanceParts =
        absentDaysDeduction + absentHoursDeduction + lateComingDeduction;
    if (totalAttendanceDeduction !== summedAttendanceParts) {
        absentDaysDeduction = Math.max(
            0,
            absentDaysDeduction + (totalAttendanceDeduction - summedAttendanceParts)
        );
    }

    let warningLetterFine = 0;
    let eobiFromBreakup = 0;
    let pessiFromBreakup = 0;
    let otherBreakupDeductions = 0;

    for (const item of deductionBreakup) {
        const name = String(item?.name || "").trim();
        const amt = Number(item?.amount || 0);
        if (/warning/i.test(name)) {
            warningLetterFine += amt;
        } else if (/\beobi\b/i.test(name)) {
            eobiFromBreakup += amt;
        } else if (/pessi|social\s*security/i.test(name)) {
            pessiFromBreakup += amt;
        } else {
            otherBreakupDeductions += amt;
        }
    }

    const warningLetterFineAmount = Math.round(warningLetterFine);
    const advanceSalaryAmount = Math.round(Number(data?.advanceSalaryDeduction || 0));
    const loanInstallmentAmount = Math.round(Number(data?.loanDeduction || 0));
    const incomeTaxAmount = Math.round(Number(data?.taxDeduction || 0));
    const eobiAmount = Math.round(eobiFromBreakup);
    const pessiAmount = Math.round(pessiFromBreakup);
    let otherDeductionsAmount = Math.round(
        otherBreakupDeductions + Number(data?.providentFundDeduction || 0)
    );

    const grossEarnings =
        basicSalaryAmount +
        medicalAllowanceAmount +
        conveyanceAllowanceAmount +
        overtimeAmount +
        bonusAmount +
        arrearsOtherAmount +
        salesCommissionAmount;

    const totalDeductions =
        absentDaysDeduction +
        absentHoursDeduction +
        lateComingDeduction +
        warningLetterFineAmount +
        advanceSalaryAmount +
        loanInstallmentAmount +
        incomeTaxAmount +
        eobiAmount +
        pessiAmount +
        otherDeductionsAmount;

    const storedNetSalary = Math.round(Number(data?.netSalary || 0));
    const computedNetSalary = grossEarnings - totalDeductions;
    const netSalaryPayable =
        data?.netSalary !== undefined && data?.netSalary !== null
            ? storedNetSalary
            : computedNetSalary;

    // Keep GROSS EARNINGS - TOTAL DEDUCTIONS strictly aligned with NET SALARY PAYABLE if small rounding drift exists
    let finalGrossEarnings = grossEarnings;
    let finalTotalDeductions = totalDeductions;
    const netDrift = netSalaryPayable - computedNetSalary;
    if (netDrift !== 0 && Math.abs(netDrift) <= 5) {
        if (netDrift > 0) {
            arrearsOtherAmount += netDrift;
            finalGrossEarnings += netDrift;
        } else {
            otherDeductionsAmount += Math.abs(netDrift);
            finalTotalDeductions += Math.abs(netDrift);
        }
    }

    // Salary Rates: Per Day Salary based on Working Days; Overtime Rate based on Basic Salary
    const fixedMonthlySalary =
        basicSalaryAmount +
        medicalAllowanceAmount +
        conveyanceAllowanceAmount +
        Math.round(otherSalaryComponents);
    const rateDaysDivisor = workingDays > 0 ? workingDays : totalDaysInMonth;
    const perDaySalary = rateDaysDivisor > 0 ? fixedMonthlySalary / rateDaysDivisor : 0;
    const perHourSalary = dutyHoursPerDay > 0 ? perDaySalary / dutyHoursPerDay : 0;
    const basicPerDay = rateDaysDivisor > 0 ? basicSalaryAmount / rateDaysDivisor : 0;
    const basicPerHour = dutyHoursPerDay > 0 ? basicPerDay / dutyHoursPerDay : 0;
    const overtimeBaseHourly = basicPerHour > 0 ? basicPerHour : perHourSalary;
    const otMultiplier = Number(data?.overtimeRateMultiplier || 1);
    const overtimeRatePerHour = overtimeBaseHourly * (otMultiplier > 0 ? otMultiplier : 1);

    const earningsRows = [
        { label: "Basic Salary", amount: basicSalaryAmount },
        { label: "Medical Allowance", amount: medicalAllowanceAmount },
        { label: "Conveyance Allowance", amount: conveyanceAllowanceAmount },
        { label: "Overtime Amount", amount: overtimeAmount },
        { label: "Bonus / Incentive", amount: bonusAmount },
        { label: "Arrears / Other", amount: arrearsOtherAmount },
        { label: "Sales Commission", amount: salesCommissionAmount },
        { label: "", amount: null },
        { label: "", amount: null },
        { label: "", amount: null },
    ];

    const deductionRows = [
        { label: "Absent Days Deduction", amount: absentDaysDeduction },
        { label: "Absent Hours Deduction", amount: absentHoursDeduction },
        { label: "Late Coming Deduction", amount: lateComingDeduction },
        { label: "Warning Letter Fine", amount: warningLetterFineAmount },
        { label: "Advance Salary", amount: advanceSalaryAmount },
        { label: "Loan Installment", amount: loanInstallmentAmount },
        { label: "Income Tax", amount: incomeTaxAmount },
        { label: "EOBI", amount: eobiAmount },
        { label: "Social Security (PESSI)", amount: pessiAmount },
        { label: "Other Deductions", amount: otherDeductionsAmount },
    ];

    const cellBorder = "1px solid #cbd5e1";
    const labelStyle: React.CSSProperties = {
        border: cellBorder,
        padding: "4px 8px",
        fontWeight: 600,
        color: "#1e293b",
        backgroundColor: "#f8fafc",
    };
    const valueStyle: React.CSSProperties = {
        border: cellBorder,
        padding: "4px 8px",
        color: "#0f172a",
        backgroundColor: "#ffffff",
    };
    const numValueStyle: React.CSSProperties = {
        ...valueStyle,
        textAlign: "right",
        fontVariantNumeric: "tabular-nums",
    };
    const sectionHeaderStyle: React.CSSProperties = {
        backgroundColor: "#000000",
        color: "#ffffff",
        fontWeight: 700,
        padding: "5px 8px",
        fontSize: "11px",
        letterSpacing: "0.04em",
        textTransform: "uppercase",
        border: "1px solid #000000",
    };

    return (
        <div
            style={{
                backgroundColor: "#ffffff",
                color: "#0f172a",
                fontFamily: "Arial, Helvetica, sans-serif",
                fontSize: "11px",
                lineHeight: 1.35,
                padding: "20px 24px",
                width: "100%",
                boxSizing: "border-box",
            }}
            className="print:p-0"
        >
            {/* Title Block */}
            <div style={{ textAlign: "center", marginBottom: "12px" }}>
                <div
                    style={{
                        fontSize: "22px",
                        fontWeight: 800,
                        letterSpacing: "0.08em",
                        color: "#000000",
                        lineHeight: 1.15,
                    }}
                >
                    IVAR
                </div>
                <div
                    style={{
                        fontSize: "13px",
                        fontWeight: 700,
                        letterSpacing: "0.06em",
                        color: "#000000",
                        marginTop: "2px",
                    }}
                >
                    SALARY SLIP
                </div>
                <div
                    style={{
                        fontSize: "11px",
                        fontWeight: 600,
                        color: "#334155",
                        marginTop: "2px",
                    }}
                >
                    Pay Period: {payPeriodLabel}
                </div>
            </div>

            <table
                style={{
                    width: "100%",
                    borderCollapse: "collapse",
                    tableLayout: "fixed",
                }}
            >
                <colgroup>
                    <col style={{ width: "22%" }} />
                    <col style={{ width: "26%" }} />
                    <col style={{ width: "4%" }} />
                    <col style={{ width: "24%" }} />
                    <col style={{ width: "24%" }} />
                </colgroup>

                <tbody>
                    {/* EMPLOYEE INFORMATION */}
                    <tr>
                        <td colSpan={5} style={sectionHeaderStyle}>
                            EMPLOYEE INFORMATION
                        </td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Employee Name</td>
                        <td style={{ ...valueStyle, fontWeight: 600, textTransform: "uppercase" }}>
                            {employee.employeeName || "-"}
                        </td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Employee ID</td>
                        <td style={valueStyle}>{employee.employeeId || "-"}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Father Name</td>
                        <td style={{ ...valueStyle, textTransform: "uppercase" }}>
                            {employee.fatherHusbandName || "-"}
                        </td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>CNIC No.</td>
                        <td style={valueStyle}>{employee.cnicNumber || "-"}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Designation</td>
                        <td style={valueStyle}>{employee.designation?.name || "-"}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Department</td>
                        <td style={valueStyle}>{employee.department?.name || "-"}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Branch / Location</td>
                        <td style={valueStyle}>{employee.location?.name || "-"}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Contact No.</td>
                        <td style={valueStyle}>{employee.contactNumber || "-"}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Employment Type</td>
                        <td style={valueStyle}>{employee.employmentStatus?.status || "-"}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}></td>
                        <td style={valueStyle}></td>
                    </tr>

                    {/* Spacer */}
                    <tr>
                        <td colSpan={5} style={{ height: "8px", border: "none" }} />
                    </tr>

                    {/* BANK DETAILS */}
                    <tr>
                        <td colSpan={5} style={sectionHeaderStyle}>
                            BANK DETAILS
                        </td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Payment Mode</td>
                        <td style={valueStyle}>{data?.paymentMode || "Bank Transfer"}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Bank Name</td>
                        <td style={valueStyle}>{data?.bankName || employee.bankName || "-"}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Account Title</td>
                        <td style={valueStyle}>{employee.accountTitle || "-"}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Branch Code</td>
                        <td style={valueStyle}>{data?.bankCode || "-"}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Account No. / IBAN</td>
                        <td colSpan={4} style={valueStyle}>
                            {data?.accountNumber || employee.accountNumber || "-"}
                        </td>
                    </tr>

                    {/* Spacer */}
                    <tr>
                        <td colSpan={5} style={{ height: "8px", border: "none" }} />
                    </tr>

                    {/* ATTENDANCE SUMMARY */}
                    <tr>
                        <td colSpan={5} style={sectionHeaderStyle}>
                            ATTENDANCE SUMMARY
                        </td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Salary Month</td>
                        <td style={valueStyle}>{payPeriodLabel}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Total Days in Month</td>
                        <td style={numValueStyle}>{formatQty(totalDaysInMonth)}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Off Days / Holidays</td>
                        <td style={numValueStyle}>{formatQty(offDaysHolidays)}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Working Days</td>
                        <td style={numValueStyle}>{formatQty(workingDays)}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Days Present</td>
                        <td style={numValueStyle}>{formatQty(daysPresent)}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Absent Days</td>
                        <td style={numValueStyle}>{formatQty(absentDays)}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Paid Leaves</td>
                        <td style={numValueStyle}>{formatQty(paidLeaves)}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Late Arrivals (Qty)</td>
                        <td style={numValueStyle}>{formatQty(lateArrivals)}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Duty Hours / Day</td>
                        <td style={numValueStyle}>{formatQty(dutyHoursPerDay)}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Absent / Short Hours</td>
                        <td style={numValueStyle}>{formatQty(absentShortHours)}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Overtime Hours</td>
                        <td style={numValueStyle}>{formatQty(overtimeHours)}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Warning Letters (Qty)</td>
                        <td style={numValueStyle}>{formatQty(warningLettersCount)}</td>
                    </tr>

                    {/* Spacer */}
                    <tr>
                        <td colSpan={5} style={{ height: "8px", border: "none" }} />
                    </tr>

                    {/* SALARY RATES */}
                    <tr>
                        <td colSpan={5} style={sectionHeaderStyle}>
                            SALARY RATES
                        </td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Fixed Monthly Salary</td>
                        <td style={numValueStyle}>{formatInt(fixedMonthlySalary)}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Per Day Salary</td>
                        <td style={numValueStyle}>{formatDec(perDaySalary)}</td>
                    </tr>
                    <tr>
                        <td style={labelStyle}>Per Hour Salary</td>
                        <td style={numValueStyle}>{formatDec(perHourSalary)}</td>
                        <td style={{ border: "none" }} />
                        <td style={labelStyle}>Overtime Rate / Hour</td>
                        <td style={numValueStyle}>{formatDec(overtimeRatePerHour)}</td>
                    </tr>

                    {/* Spacer */}
                    <tr>
                        <td colSpan={5} style={{ height: "8px", border: "none" }} />
                    </tr>

                    {/* EARNINGS & DEDUCTIONS HEADER */}
                    <tr>
                        <td style={sectionHeaderStyle}>EARNINGS</td>
                        <td style={{ ...sectionHeaderStyle, textAlign: "right" }}>Amount (Rs.)</td>
                        <td style={{ border: "none" }} />
                        <td style={sectionHeaderStyle}>DEDUCTIONS</td>
                        <td style={{ ...sectionHeaderStyle, textAlign: "right" }}>Amount (Rs.)</td>
                    </tr>

                    {/* EARNINGS & DEDUCTIONS ROWS */}
                    {deductionRows.map((ded, idx) => {
                        const earn = earningsRows[idx];
                        return (
                            <tr key={idx}>
                                <td style={earn.label ? labelStyle : valueStyle}>{earn.label}</td>
                                <td style={earn.amount !== null ? numValueStyle : valueStyle}>
                                    {earn.amount !== null ? formatInt(earn.amount) : ""}
                                </td>
                                <td style={{ border: "none" }} />
                                <td style={labelStyle}>{ded.label}</td>
                                <td style={numValueStyle}>{formatInt(ded.amount)}</td>
                            </tr>
                        );
                    })}

                    {/* GROSS EARNINGS & TOTAL DEDUCTIONS */}
                    <tr>
                        <td
                            style={{
                                ...labelStyle,
                                fontWeight: 700,
                                backgroundColor: "#e2e8f0",
                                borderTop: "1.5px solid #000000",
                                borderBottom: "1.5px solid #000000",
                            }}
                        >
                            GROSS EARNINGS
                        </td>
                        <td
                            style={{
                                ...numValueStyle,
                                fontWeight: 700,
                                backgroundColor: "#e2e8f0",
                                borderTop: "1.5px solid #000000",
                                borderBottom: "1.5px solid #000000",
                            }}
                        >
                            {formatInt(finalGrossEarnings)}
                        </td>
                        <td style={{ border: "none" }} />
                        <td
                            style={{
                                ...labelStyle,
                                fontWeight: 700,
                                backgroundColor: "#e2e8f0",
                                borderTop: "1.5px solid #000000",
                                borderBottom: "1.5px solid #000000",
                            }}
                        >
                            TOTAL DEDUCTIONS
                        </td>
                        <td
                            style={{
                                ...numValueStyle,
                                fontWeight: 700,
                                backgroundColor: "#e2e8f0",
                                borderTop: "1.5px solid #000000",
                                borderBottom: "1.5px solid #000000",
                            }}
                        >
                            {formatInt(finalTotalDeductions)}
                        </td>
                    </tr>

                    {/* Spacer */}
                    <tr>
                        <td colSpan={5} style={{ height: "8px", border: "none" }} />
                    </tr>

                    {/* NET SALARY PAYABLE */}
                    <tr>
                        <td
                            style={{
                                ...labelStyle,
                                fontWeight: 700,
                                fontSize: "12px",
                                backgroundColor: "#f1f5f9",
                                border: "1.5px solid #000000",
                            }}
                        >
                            NET SALARY PAYABLE
                        </td>
                        <td
                            colSpan={4}
                            style={{
                                ...valueStyle,
                                fontWeight: 800,
                                fontSize: "13px",
                                backgroundColor: "#f1f5f9",
                                border: "1.5px solid #000000",
                            }}
                        >
                            Rs. {formatInt(netSalaryPayable)}
                        </td>
                    </tr>

                    {/* Amount in Words */}
                    <tr>
                        <td style={labelStyle}>Amount in Words</td>
                        <td colSpan={4} style={{ ...valueStyle, fontStyle: "italic" }}>
                            {numberToWordsPKR(netSalaryPayable)}
                        </td>
                    </tr>

                    {/* Spacer */}
                    <tr>
                        <td colSpan={5} style={{ height: "6px", border: "none" }} />
                    </tr>

                    {/* Remarks */}
                    <tr>
                        <td style={labelStyle}>Remarks</td>
                        <td colSpan={4} style={{ ...valueStyle, minHeight: "22px" }}>
                            {data?.remarks || ""}
                        </td>
                    </tr>
                </tbody>
            </table>

            {/* Signature Section */}
            <table
                style={{
                    width: "100%",
                    borderCollapse: "collapse",
                    tableLayout: "fixed",
                    marginTop: "24px",
                }}
            >
                <colgroup>
                    <col style={{ width: "22%" }} />
                    <col style={{ width: "26%" }} />
                    <col style={{ width: "4%" }} />
                    <col style={{ width: "24%" }} />
                    <col style={{ width: "24%" }} />
                </colgroup>
                <tbody>
                    <tr>
                        <td style={{ padding: "12px 4px 4px 0", fontWeight: 600 }}>
                            Prepared By (HR)
                        </td>
                        <td
                            style={{
                                padding: "12px 8px 4px 8px",
                                borderBottom: "1px solid #475569",
                            }}
                        />
                        <td />
                        <td style={{ padding: "12px 4px 4px 8px", fontWeight: 600 }}>
                            Approved By
                        </td>
                        <td
                            style={{
                                padding: "12px 8px 4px 8px",
                                borderBottom: "1px solid #475569",
                            }}
                        />
                    </tr>
                    <tr>
                        <td colSpan={5} style={{ height: "14px" }} />
                    </tr>
                    <tr>
                        <td style={{ padding: "12px 4px 4px 0", fontWeight: 600 }}>
                            Employee Signature
                        </td>
                        <td
                            style={{
                                padding: "12px 8px 4px 8px",
                                borderBottom: "1px solid #475569",
                            }}
                        />
                        <td />
                        <td style={{ padding: "12px 4px 4px 8px", fontWeight: 600 }}>
                            Received On (Date)
                        </td>
                        <td
                            style={{
                                padding: "12px 8px 4px 8px",
                                borderBottom: "1px solid #475569",
                            }}
                        />
                    </tr>
                </tbody>
            </table>

            {/* Computer Generated Footer */}
            <div
                style={{
                    marginTop: "18px",
                    textAlign: "center",
                    fontSize: "10px",
                    color: "#475569",
                    fontStyle: "italic",
                }}
            >
                This is a computer-generated salary slip.
            </div>
        </div>
    );
}
