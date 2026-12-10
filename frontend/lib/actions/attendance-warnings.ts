'use server';

import { authFetch } from '@/lib/auth';

export interface AttendanceWarningReportItem {
  id: string;
  employeeUuid: string;
  employeeId: string;
  employeeName: string;
  departmentId?: string | null;
  departmentName?: string | null;
  subDepartmentId?: string | null;
  subDepartmentName?: string | null;
  designationName?: string | null;
  contactNumber?: string | null;
  officialEmail?: string | null;
  yearMonth: string;
  warningType: string;
  lateCount: number;
  lateDates: string[];
  title: string;
  message: string;
  isRead: boolean;
  readAt?: string | null;
  pushSent: boolean;
  pushSentAt?: string | null;
  pushError?: string | null;
  issuedAt: string;
}

export interface AttendanceWarningsSummary {
  total: number;
  read: number;
  unread: number;
  pushSent: number;
}

export async function getAttendanceWarningsReport(filters?: {
  employeeId?: string;
  departmentId?: string;
  subDepartmentId?: string;
  yearMonth?: string;
  dateFrom?: Date | string;
  dateTo?: Date | string;
  status?: 'all' | 'read' | 'unread';
}): Promise<{
  status: boolean;
  data?: AttendanceWarningReportItem[];
  summary?: AttendanceWarningsSummary;
  message?: string;
}> {
  try {
    const params = new URLSearchParams();
    if (filters?.employeeId) params.append('employeeId', filters.employeeId);
    if (filters?.departmentId && filters.departmentId !== 'all') {
      params.append('departmentId', filters.departmentId);
    }
    if (filters?.subDepartmentId && filters.subDepartmentId !== 'all') {
      params.append('subDepartmentId', filters.subDepartmentId);
    }
    if (filters?.yearMonth) params.append('yearMonth', filters.yearMonth);
    if (filters?.status && filters.status !== 'all') {
      params.append('status', filters.status);
    }
    if (filters?.dateFrom) {
      const d =
        filters.dateFrom instanceof Date
          ? `${filters.dateFrom.getFullYear()}-${String(filters.dateFrom.getMonth() + 1).padStart(2, '0')}-${String(filters.dateFrom.getDate()).padStart(2, '0')}`
          : filters.dateFrom;
      params.append('dateFrom', d);
    }
    if (filters?.dateTo) {
      const d =
        filters.dateTo instanceof Date
          ? `${filters.dateTo.getFullYear()}-${String(filters.dateTo.getMonth() + 1).padStart(2, '0')}-${String(filters.dateTo.getDate()).padStart(2, '0')}`
          : filters.dateTo;
      params.append('dateTo', d);
    }

    const res = await authFetch(`/attendances/warnings/report?${params.toString()}`);
    if (!res.ok) {
      const errorData = res.data;
      return {
        status: false,
        message: errorData?.message || `HTTP error! status: ${res.status}`,
      };
    }
    return res.data;
  } catch (error) {
    console.error('Error fetching attendance warnings report:', error);
    return {
      status: false,
      message:
        error instanceof Error
          ? error.message
          : 'Failed to fetch attendance warnings report.',
    };
  }
}
