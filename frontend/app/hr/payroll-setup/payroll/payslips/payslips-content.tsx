"use client";

import { useState, useTransition, useMemo, useCallback, useId } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Search, Printer, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { getPayslips, getPayslipDetail } from "@/lib/actions/payroll";
import { format } from "date-fns";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PayslipTemplate, type PayslipDetailData } from "./payslip-template";
import DataTable from "@/components/common/data-table";
import { getColumns, type PayslipRow } from "./columns";
import { MonthYearPicker } from "@/components/ui/month-year-picker";
import { EmployeeSelect } from "@/components/employees/employee-select";
import { Autocomplete } from "@/components/ui/autocomplete";
import jsPDF from "jspdf";
import * as htmlToImage from 'html-to-image';
import { useAuth } from "@/components/providers/auth-provider";

interface DepartmentOption {
    id: string;
    name: string;
}

interface SubDepartmentOption {
    id: string;
    name: string;
    departmentId: string;
}

interface PayslipListRow extends PayslipRow {
    employee: PayslipRow["employee"] & {
        id?: string;
    };
}

interface PayslipsContentProps {
    departments: DepartmentOption[];
    subDepartments: SubDepartmentOption[];
}

export function PayslipsContent({ departments, subDepartments }: PayslipsContentProps) {
    const [isPending, startTransition] = useTransition();
    const { user, isAdmin, hasPermission } = useAuth();
    const [data, setData] = useState<PayslipListRow[]>([]);
    const [filters, setFilters] = useState({
        monthYear: format(new Date(), "yyyy-MM"),
        departmentId: "all",
        subDepartmentId: "all",
        employeeId: "all",
    });

    // Allow view all if admin OR has payroll.create permission
    const canViewAll = isAdmin() || hasPermission("payroll.create");
    const effectiveDepartmentId = canViewAll ? filters.departmentId : "all";
    const effectiveSubDepartmentId = canViewAll ? filters.subDepartmentId : "all";
    const effectiveEmployeeId = !canViewAll && user?.employeeId ? user.employeeId : filters.employeeId;

    const [viewingDetail, setViewingDetail] = useState<PayslipDetailData | null>(null);
    const [isViewingModalOpen, setIsViewingModalOpen] = useState(false);
    const [isFetchingDetail, setIsFetchingDetail] = useState(false);
    const [isDownloading, setIsDownloading] = useState(false);
    const captureContainerId = useId();

    const filteredSubDepartments = useMemo(() => {
        if (effectiveDepartmentId === "all") return subDepartments;
        return subDepartments.filter((sd) => sd.departmentId === effectiveDepartmentId);
    }, [effectiveDepartmentId, subDepartments]);

    const handleSearch = () => {
        startTransition(async () => {
            const [year, month] = filters.monthYear.split("-");
            const result = await getPayslips({
                month,
                year,
                departmentId: effectiveDepartmentId,
                subDepartmentId: effectiveSubDepartmentId,
                employeeId: effectiveEmployeeId,
            });

            if (result.status) {
                const rows = (result.data || []) as PayslipListRow[];
                const filteredData = !canViewAll && user?.employeeId
                    ? rows.filter((row) => row.employee?.id === user.employeeId || row.employeeId === user.employeeId)
                    : rows;
                setData(filteredData);
                if (rows.length === 0) {
                    toast.info("No confirmed payroll records found for selected criteria.");
                }
            } else {
                toast.error(result.message);
            }
        });
    };

    const handleView = useCallback(async (detailId: string) => {
        setIsFetchingDetail(true);
        const result = await getPayslipDetail(detailId);
        setIsFetchingDetail(false);

        if (result.status) {
            setViewingDetail(result.data as PayslipDetailData);
            setIsViewingModalOpen(true);
        } else {
            toast.error(result.message);
        }
    }, []);

    const handleDownload = useCallback(async (detailId: string) => {
        setIsDownloading(true);
        const toastId = toast.loading("Generating payslip PDF...");

        try {
            const result = await getPayslipDetail(detailId);
            if (!result.status) {
                toast.error(result.message, { id: toastId });
                return;
            }

            const detail = result.data as PayslipDetailData;
            setViewingDetail(detail); // Reuse this state temporarily for rendering

            // Small delay to ensure React has updated the DOM in the hidden ref
            await new Promise(resolve => setTimeout(resolve, 500));

            const targetNode = document.getElementById(captureContainerId);
            if (targetNode) {
                const dataUrl = await htmlToImage.toPng(targetNode, {
                    backgroundColor: '#ffffff',
                    pixelRatio: 2,
                });

                const pdf = new jsPDF("p", "mm", "a4");
                const imgProps = pdf.getImageProperties(dataUrl);
                const pageWidth = pdf.internal.pageSize.getWidth();
                const pageHeight = pdf.internal.pageSize.getHeight();
                const margin = 4;
                const maxWidth = pageWidth - margin * 2;
                const maxHeight = pageHeight - margin * 2;
                const scale = Math.min(maxWidth / imgProps.width, maxHeight / imgProps.height);
                const renderWidth = imgProps.width * scale;
                const renderHeight = imgProps.height * scale;
                const offsetX = (pageWidth - renderWidth) / 2;

                pdf.addImage(dataUrl, "PNG", offsetX, margin, renderWidth, renderHeight);
                pdf.save(`payslip-${detail.employee?.employeeId || "employee"}-${detail.payroll?.month || ""}-${detail.payroll?.year || ""}.pdf`);
                toast.success("Payslip downloaded successfully", { id: toastId });
            } else {
                toast.error("Failed to capture payslip content", { id: toastId });
            }
        } catch (error) {
            console.error("Download error:", error);
            toast.error("An error occurred while downloading the payslip", { id: toastId });
        } finally {
            setIsDownloading(false);
            if (!isViewingModalOpen) setViewingDetail(null);
        }
    }, [captureContainerId, isViewingModalOpen]);

    const columns = useMemo(
        () => getColumns(handleView, handleDownload),
        [handleView, handleDownload]
    );

    const handlePrintIndividual = () => {
        window.print();
    };

    return (
        <div className="space-y-6">
            <Card className="print:hidden">
                <CardHeader className="flex flex-row items-center justify-between">
                    <CardTitle>View / Search Payslips</CardTitle>
                    <div className="flex gap-2">
                        <Button variant="outline" size="sm" onClick={() => window.print()}>
                            <Printer className="h-4 w-4 mr-2" />
                            Print
                        </Button>
                        <Button variant="outline" size="sm">
                            <Download className="h-4 w-4 mr-2" />
                            Export CSV
                        </Button>
                    </div>
                </CardHeader>
                <CardContent>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
                        {canViewAll && (
                            <>
                                <div className="space-y-2">
                                    <Label>Department</Label>
                                    <Autocomplete
                                        options={departments.map(d => ({ value: d.id, label: d.name }))}
                                        value={filters.departmentId}
                                        onValueChange={(value) => setFilters({ ...filters, departmentId: value || "all", subDepartmentId: "all", employeeId: "all" })}
                                        placeholder="Select Department"
                                        searchPlaceholder="Search department..."
                                    />
                                </div>
                                <div className="space-y-2">
                                    <Label>Sub Department</Label>
                                    <Autocomplete
                                        options={filteredSubDepartments.map(sd => ({ value: sd.id, label: sd.name }))}
                                        value={filters.subDepartmentId}
                                        onValueChange={(value) => setFilters({ ...filters, subDepartmentId: value || "all", employeeId: "all" })}
                                        disabled={filters.departmentId === "all"}
                                        placeholder="Select Sub Department"
                                        searchPlaceholder="Search sub department..."
                                    />
                                </div>
                                <div className="space-y-2">
                                    <Label>Employee</Label>
                                    <EmployeeSelect
                                        value={filters.employeeId}
                                        onValueChange={(value) => setFilters({ ...filters, employeeId: value || "all" })}
                                        departmentId={filters.departmentId}
                                        subDepartmentId={filters.subDepartmentId}
                                        includeAllOption
                                        placeholder="Select Employee"
                                        searchPlaceholder="Search employee..."
                                    />
                                </div>
                            </>
                        )}
                        <div className="space-y-2">
                            <Label>Month-Year</Label>
                            <MonthYearPicker
                                value={filters.monthYear}
                                onChange={(val) => setFilters({ ...filters, monthYear: Array.isArray(val) ? val[0] : val })}
                            />
                        </div>
                    </div>
                    <div className="mt-4 flex justify-end">
                        <Button onClick={handleSearch} disabled={isPending || isFetchingDetail} className="w-full md:w-auto">
                            {isPending || isFetchingDetail ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Search className="h-4 w-4 mr-2" />}
                            Search
                        </Button>
                    </div>
                </CardContent>
            </Card>

            <Card className="print:hidden px-4 py-4">
                <DataTable
                    columns={columns}
                    data={data}
                    searchFields={[
                        { key: "employee.employeeName", label: "Employee Name" },
                        { key: "employee.employeeId", label: "Employee ID" },
                    ]}
                    tableId="payslip-content"
                />
            </Card>

            {/* Viewing Modal */}
            <Dialog open={isViewingModalOpen} onOpenChange={setIsViewingModalOpen}>
                <DialogContent className="payslip-dialog-content !max-w-none !w-[100vw] !h-[100vh] !max-h-none !rounded-none !border-0 p-0 [&>div[data-slot=scroll-area]]:h-full [&>div[data-slot=scroll-area]]:max-h-screen">
                    <DialogHeader className="print:hidden p-6 bg-white border-b shadow-sm">
                        <DialogTitle className="flex justify-between items-center pr-8">
                            <span>Employee Payslip Detail</span>
                            <div className="flex gap-2">
                                {viewingDetail?.id && (
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={isDownloading}
                                        onClick={() => {
                                            if (viewingDetail.id) {
                                                handleDownload(viewingDetail.id);
                                            }
                                        }}
                                    >
                                        {isDownloading ? (
                                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                                        ) : (
                                            <Download className="h-4 w-4 mr-2" />
                                        )}
                                        Download PDF
                                    </Button>
                                )}
                                <Button size="sm" variant="outline" onClick={handlePrintIndividual}>
                                    <Printer className="h-4 w-4 mr-2" />
                                    Print Individual
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => setIsViewingModalOpen(false)}>
                                    Close
                                </Button>
                            </div>
                        </DialogTitle>
                    </DialogHeader>
                    {viewingDetail && (
                        <div className="min-h-full bg-gray-50/50 p-4 md:p-8 flex justify-center">
                             <div className="w-full max-w-[840px] bg-white shadow-sm">
                                <PayslipTemplate data={viewingDetail} />
                             </div>
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            {/* Hidden container for PDF generation */}
            <div className="fixed -left-[9999px] top-0 overflow-hidden">
                <div id={captureContainerId} className="w-[794px] bg-white">
                    {viewingDetail && <PayslipTemplate data={viewingDetail} />}
                </div>
            </div>

            {/* Print styles for the modal content */}
            <style jsx global>{`
        @media print {
          body * {
            visibility: hidden;
          }
          .payslip-dialog-content, .payslip-dialog-content * {
            visibility: visible;
          }
          .payslip-dialog-content {
            position: absolute;
            left: 0;
            top: 0;
            width: 100% !important;
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
            box-shadow: none !important;
            border: none !important;
            padding: 0 !important;
            margin: 0 !important;
            background: white !important;
          }
          /* Reset scroll area constraints for print */
          .payslip-dialog-content > div[data-slot="scroll-area"] {
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
          }
          /* Hide scrollbars in print if any */
          ::-webkit-scrollbar {
            display: none;
          }
          .print\:hidden {
            display: none !important;
          }
          .DialogContent-root {
             max-height: none !important;
             overflow: visible !important;
          }
        }
      `}</style>
        </div>
    );
}
