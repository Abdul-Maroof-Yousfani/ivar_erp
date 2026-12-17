'use server';
import { authFetch } from '@/lib/auth';
import { revalidatePath } from 'next/cache';

export interface AttendanceRequestQuery {
  id: string;
  employeeId?: string | null;
  employeeUuid?: string | null;
  employeeCode?: string | null;
  employeeName?: string | null;
  department?: string | null;
  subDepartment?: string | null;
  designation?: string | null;
  attendanceDate: string;
  clockInTimeRequest?: string | null;
  clockOutTimeRequest?: string | null;
  breakIn?: string | null;
  breakOut?: string | null;
  query: string;
  approval1?: string | null;
  approval1Status?: string | null;
  approval1Date?: string | null;
  approval2?: string | null;
  approval2Status?: string | null;
  approval2Date?: string | null;
  approvalStatus: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  rejectionReason?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

// Get all attendance request queries
export async function getAllAttendanceRequestQueries(): Promise<{ status: boolean; data?: AttendanceRequestQuery[]; message?: string }> {
  try {
    const res = await authFetch(`/attendance-request-queries`, {});
    if (!res.ok) {
      const errorData = res.data || { message: 'Failed to fetch attendance request queries' };
      return { status: false, message: errorData.message || `HTTP error! status: ${res.status}` };
    }
    const result = res.data;
    return { status: true, data: result.data || result };
  } catch (error) {
    console.error('Error fetching attendance request queries:', error);
    return {
      status: false,
      message: error instanceof Error ? error.message : 'Failed to fetch attendance request queries. Please check your connection.',
    };
  }
}

// Get attendance request query by ID
export async function getAttendanceRequestQueryById(id: string): Promise<{ status: boolean; data?: AttendanceRequestQuery; message?: string }> {
  try {
    const res = await authFetch(`/attendance-request-queries/${id}`, {});
    if (!res.ok) {
      const errorData = res.data || { message: 'Failed to fetch attendance request query' };
      return { status: false, message: errorData.message || `HTTP error! status: ${res.status}` };
    }
    const result = res.data;
    return { status: true, data: result.data || result };
  } catch (error) {
    console.error('Error fetching attendance request query:', error);
    return {
      status: false,
      message: error instanceof Error ? error.message : 'Failed to fetch attendance request query',
    };
  }
}

// Create attendance request query
export async function createAttendanceRequestQuery(data: Omit<AttendanceRequestQuery, 'id' | 'createdAt' | 'updatedAt'>): Promise<{ status: boolean; data?: AttendanceRequestQuery; message?: string }> {
  try {
    const res = await authFetch(`/attendance-request-queries`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const errorData = res.data || { message: 'Failed to create attendance request query' };
      return { status: false, message: errorData.message || `HTTP error! status: ${res.status}` };
    }
    const result = res.data;
    if (result.status && result.data) {
      revalidatePath('/hr/attendance/request-list');
      revalidatePath('/hr/attendance/view');
      return { status: true, data: result.data };
    }

    if (result.status === false) {
      return { status: false, message: result.message || 'Failed to create attendance request query' };
    }

    if (result.id || result.status) {
      revalidatePath('/hr/attendance/request-list');
      revalidatePath('/hr/attendance/view');
    }
    return { status: true, data: result.data || result };
  } catch (error) {
    console.error('Error creating attendance request query:', error);
    return {
      status: false,
      message: error instanceof Error ? error.message : 'Failed to create attendance request query',
    };
  }
}

// Update attendance request query
export async function updateAttendanceRequestQuery(id: string, data: Partial<AttendanceRequestQuery>): Promise<{ status: boolean; data?: AttendanceRequestQuery; message?: string }> {
  try {
    const res = await authFetch(`/attendance-request-queries/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const errorData = res.data || { message: 'Failed to update attendance request query' };
      return { status: false, message: errorData.message || `HTTP error! status: ${res.status}` };
    }
    const result = res.data;
    if (result.status && result.data) {
      revalidatePath('/hr/attendance/request-list');
      return { status: true, data: result.data };
    }
    if (result.id || result.status) {
      revalidatePath('/hr/attendance/request-list');
    }
    return { status: true, data: result.data || result };
  } catch (error) {
    console.error('Error updating attendance request query:', error);
    return {
      status: false,
      message: error instanceof Error ? error.message : 'Failed to update attendance request query',
    };
  }
}

// Approve attendance request query (optional level 1 or 2)
export async function approveAttendanceRequestQuery(
  id: string,
  level?: 1 | 2,
): Promise<{ status: boolean; data?: AttendanceRequestQuery; message?: string }> {
  try {
    const endpoint = level
      ? `/attendance-request-queries/${id}/approve-level/${level}`
      : `/attendance-request-queries/${id}/approve`;
    const res = await authFetch(endpoint, {
      method: 'PUT',
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const errorData = res.data || { message: 'Failed to approve attendance request query' };
      return { status: false, message: errorData.message || `HTTP error! status: ${res.status}` };
    }
    const result = res.data;
    if (result.status === false) {
      return { status: false, message: result.message || 'Failed to approve attendance request query' };
    }
    revalidatePath('/hr/attendance/request-list');
    revalidatePath('/hr/attendance/view');
    return {
      status: true,
      data: result.data || result,
      message: result.message || 'Attendance request query approved successfully',
    };
  } catch (error) {
    console.error('Error approving attendance request query:', error);
    return {
      status: false,
      message: error instanceof Error ? error.message : 'Failed to approve attendance request query',
    };
  }
}

// Reject attendance request query (optional level 1 or 2)
export async function rejectAttendanceRequestQuery(
  id: string,
  rejectionReason: string,
  level?: 1 | 2,
): Promise<{ status: boolean; data?: AttendanceRequestQuery; message?: string }> {
  try {
    const endpoint = level
      ? `/attendance-request-queries/${id}/reject-level/${level}`
      : `/attendance-request-queries/${id}/reject`;
    const res = await authFetch(endpoint, {
      method: 'PUT',
      body: JSON.stringify({ rejectionReason }),
    });
    if (!res.ok) {
      const errorData = res.data || { message: 'Failed to reject attendance request query' };
      return { status: false, message: errorData.message || `HTTP error! status: ${res.status}` };
    }
    const result = res.data;
    if (result.status === false) {
      return { status: false, message: result.message || 'Failed to reject attendance request query' };
    }
    revalidatePath('/hr/attendance/request-list');
    return {
      status: true,
      data: result.data || result,
      message: result.message || 'Attendance request query rejected successfully',
    };
  } catch (error) {
    console.error('Error rejecting attendance request query:', error);
    return {
      status: false,
      message: error instanceof Error ? error.message : 'Failed to reject attendance request query',
    };
  }
}

// Delete attendance request query
export async function deleteAttendanceRequestQuery(id: string): Promise<{ status: boolean; message?: string }> {
  try {
    const res = await authFetch(`/attendance-request-queries/${id}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const errorData = res.data || { message: 'Failed to delete attendance request query' };
      return { status: false, message: errorData.message || `HTTP error! status: ${res.status}` };
    }
    const result = res.data;
    if (result.status === false) {
      return { status: false, message: result.message || 'Failed to delete attendance request query' };
    }
    revalidatePath('/hr/attendance/request-list');
    return { status: true, message: 'Attendance request query deleted successfully' };
  } catch (error) {
    console.error('Error deleting attendance request query:', error);
    return {
      status: false,
      message: error instanceof Error ? error.message : 'Failed to delete attendance request query',
    };
  }
}
