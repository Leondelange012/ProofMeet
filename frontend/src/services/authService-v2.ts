import axios from 'axios';

// ============================================
// TYPES
// ============================================

export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export type UserType = 'COURT_REP' | 'PARTICIPANT';

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  userType: UserType;
  
  // Court Rep specific
  courtName?: string;
  badgeNumber?: string;
  
  // Participant specific
  caseNumber?: string;
  courtRepId?: string;
  courtRep?: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
  };
}

export interface CourtRepRegisterRequest {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  courtName?: string;
  badgeNumber?: string;
}

export interface ParticipantRegisterRequest {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  caseNumber: string;
  courtRepEmail: string;
  phoneNumber?: string;
}

export interface LoginResponse {
  token: string;
  user: User;
}

// ============================================
// API CONFIGURATION
// ============================================

const API_BASE_URL = (import.meta as any).env?.VITE_API_BASE_URL || 'https://proofmeet-backend-production.up.railway.app/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Add auth token to requests
api.interceptors.request.use((config) => {
  // Try to get token from Zustand persist storage
  try {
    const stored = localStorage.getItem('proofmeet-auth-v2');
    if (stored) {
      const authData = JSON.parse(stored);
      // Zustand persist stores the state object directly (not wrapped in 'state')
      // The partialize function selects which fields to persist
      const token = authData.token || (authData.state && authData.state.token);
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      } else {
        console.warn('⚠️ No token found in auth storage for request:', config.url);
      }
    } else {
      console.warn('⚠️ No auth data found in localStorage for request:', config.url);
    }
  } catch (e) {
    // Invalid token format, ignore
    console.warn('❌ Failed to parse auth token from localStorage:', e);
  }
  return config;
});

// ============================================
// AUTH SERVICE
// ============================================

export const authServiceV2 = {
  /**
   * Register a Court Representative
   */
  async registerCourtRep(data: CourtRepRegisterRequest): Promise<ApiResponse<{ userId: string; email: string }>> {
    try {
      const response = await api.post('/auth/register/court-rep', data);
      return response.data;
    } catch (error: any) {
      return {
        success: false,
        error: error.response?.data?.error || 'Registration failed',
      };
    }
  },

  /**
   * Register a Participant
   */
  async registerParticipant(data: ParticipantRegisterRequest): Promise<ApiResponse<{ userId: string; email: string }>> {
    try {
      const response = await api.post('/auth/register/participant', data);
      return response.data;
    } catch (error: any) {
      // Include the backend's `details.message` when present. Registration
      // failures here are usually a mistyped Court Rep email, and the backend
      // explains exactly that - dropping it left the user with a bare
      // "Court Representative not found" and no idea what to do next.
      const body = error.response?.data;
      const detail = body?.details?.message;
      const base = body?.error || 'Registration failed';
      return {
        success: false,
        error: detail ? `${base}. ${detail}` : base,
      };
    }
  },

  /**
   * Login (works for both Court Rep and Participant)
   */
  async login(email: string, password: string): Promise<ApiResponse<LoginResponse>> {
    try {
      const response = await api.post('/auth/login', { email, password });
      return response.data;
    } catch (error: any) {
      return {
        success: false,
        error: error.response?.data?.error || 'Login failed',
      };
    }
  },

  /**
   * Get current user info
   */
  async getCurrentUser(): Promise<ApiResponse<User>> {
    try {
      const response = await api.get('/auth/me');
      return response.data;
    } catch (error: any) {
      return {
        success: false,
        error: error.response?.data?.error || 'Failed to get user data',
      };
    }
  },

  /**
   * Verify email with token
   */
  async verifyEmail(token: string): Promise<ApiResponse> {
    try {
      const response = await api.get(`/auth/verify-email/${token}`);
      return response.data;
    } catch (error: any) {
      return {
        success: false,
        error: error.response?.data?.error || 'Email verification failed',
      };
    }
  },

  /**
   * Track activity event (mouse, keyboard, etc.)
   */
  async trackActivity(
    attendanceId: string,
    eventType: 'MOUSE_MOVE' | 'KEYBOARD' | 'SCROLL' | 'CLICK' | 'IDLE' | 'ACTIVE',
    metadata?: any
  ): Promise<ApiResponse> {
    try {
      const response = await api.post('/participant/track-activity', {
        attendanceId,
        eventType,
        metadata,
      });
      return response.data;
    } catch (error: any) {
      return {
        success: false,
        error: error.response?.data?.error || 'Failed to track activity',
      };
    }
  },

  /**
   * Record temporary leave (user can rejoin)
   */
  async leaveMeetingTemp(
    attendanceId: string,
    reason?: string
  ): Promise<ApiResponse<any>> {
    try {
      const response = await api.post('/participant/leave-meeting-temp', {
        attendanceId,
        reason,
      });
      return response.data;
    } catch (error: any) {
      return {
        success: false,
        error: error.response?.data?.error || 'Failed to record leave event',
      };
    }
  },

  /**
   * Record rejoin after temporary leave
   */
  async rejoinMeeting(attendanceId: string): Promise<ApiResponse<any>> {
    try {
      const response = await api.post('/participant/rejoin-meeting', {
        attendanceId,
      });
      return response.data;
    } catch (error: any) {
      return {
        success: false,
        error: error.response?.data?.error || 'Failed to record rejoin event',
      };
    }
  },
};

