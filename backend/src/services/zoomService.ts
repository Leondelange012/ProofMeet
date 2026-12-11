/**
 * Zoom API Integration Service
 * Handles Zoom meeting creation and management
 */

import axios from 'axios';
import { logger } from '../utils/logger';

// Zoom API credentials - MUST be set in environment variables
const ZOOM_ACCOUNT_ID = process.env['ZOOM_ACCOUNT_ID'];
const ZOOM_CLIENT_ID = process.env['ZOOM_CLIENT_ID'];
const ZOOM_CLIENT_SECRET = process.env['ZOOM_CLIENT_SECRET'];

if (!ZOOM_ACCOUNT_ID || !ZOOM_CLIENT_ID || !ZOOM_CLIENT_SECRET) {
  logger.error('❌ ZOOM API credentials not configured. Please set ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, and ZOOM_CLIENT_SECRET environment variables.');
}

interface ZoomMeetingOptions {
  topic: string;
  agenda?: string;
  duration: number; // in minutes
  startTime?: Date;
  timezone?: string;
  password?: string;
  settings?: {
    join_before_host?: boolean;
    waiting_room?: boolean;
    mute_upon_entry?: boolean;
    approval_type?: number; // 0=auto approve, 1=manual approve, 2=no registration
  };
}

interface ZoomMeeting {
  id: string;
  topic: string;
  join_url: string;
  start_url: string;
  password: string;
  start_time: string;
  duration: number;
  timezone: string;
  created_at: string;
}

class ZoomService {
  private accessToken: string | null = null;
  private tokenExpiry: Date | null = null;

  /**
   * Get OAuth access token for Zoom API
   */
  private async getAccessToken(): Promise<string> {
    try {
      // Check if we have a valid cached token
      if (this.accessToken && this.tokenExpiry && this.tokenExpiry > new Date()) {
        return this.accessToken;
      }

      logger.info('Requesting new Zoom access token...');

      // Request new token using Server-to-Server OAuth
      const response = await axios.post(
        'https://zoom.us/oauth/token',
        new URLSearchParams({
          grant_type: 'account_credentials',
          account_id: ZOOM_ACCOUNT_ID,
        }),
        {
          headers: {
            'Authorization': `Basic ${Buffer.from(`${ZOOM_CLIENT_ID}:${ZOOM_CLIENT_SECRET}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        }
      );

      this.accessToken = response.data.access_token;
      // Set expiry to 5 minutes before actual expiry for safety
      this.tokenExpiry = new Date(Date.now() + (response.data.expires_in - 300) * 1000);

      logger.info('Zoom access token obtained successfully');
      return this.accessToken;
    } catch (error: any) {
      logger.error('Failed to get Zoom access token:', error.response?.data || error.message);
      throw new Error('Failed to authenticate with Zoom API');
    }
  }

  /**
   * Verify Zoom credentials are configured and currently valid.
   *
   * Deliberately bypasses the getAccessToken() cache and requests a fresh
   * token: a cached token proves only that credentials worked up to an hour
   * ago, which would hide a revoked or expired secret for that long.
   *
   * Never returns the token or the client secret.
   */
  async verifyCredentials(): Promise<{
    ok: boolean;
    accountId?: string;
    planType?: string;
    accountEmail?: string;
    error?: string;
    missingConfig?: string[];
  }> {
    // Distinguish "not configured" from "configured but rejected" - very
    // different problems with very different fixes.
    const missingConfig = [
      !ZOOM_ACCOUNT_ID && 'ZOOM_ACCOUNT_ID',
      !ZOOM_CLIENT_ID && 'ZOOM_CLIENT_ID',
      !ZOOM_CLIENT_SECRET && 'ZOOM_CLIENT_SECRET',
    ].filter(Boolean) as string[];

    if (missingConfig.length > 0) {
      return {
        ok: false,
        error: 'Zoom credentials not configured',
        missingConfig,
      };
    }

    try {
      const response = await axios.post(
        'https://zoom.us/oauth/token',
        new URLSearchParams({
          grant_type: 'account_credentials',
          account_id: ZOOM_ACCOUNT_ID!,
        }),
        {
          headers: {
            'Authorization': `Basic ${Buffer.from(`${ZOOM_CLIENT_ID}:${ZOOM_CLIENT_SECRET}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          timeout: 10000,
        }
      );

      if (!response.data?.access_token) {
        return { ok: false, error: 'Zoom returned no access token' };
      }

      // Report the account's plan type. Webhook event subscriptions require a
      // paid plan (Pro or higher); on a Basic/free account everything can be
      // configured and the URL validation handshake still succeeds, but Zoom
      // never delivers events. That failure is completely silent, so surface
      // the plan here rather than leaving it to be rediscovered.
      let planType: string | undefined;
      let accountEmail: string | undefined;
      try {
        const me = await axios.get('https://api.zoom.us/v2/users/me', {
          headers: { Authorization: `Bearer ${response.data.access_token}` },
          timeout: 10000,
        });
        const typeMap: Record<number, string> = {
          1: 'Basic (free) - webhooks NOT delivered',
          2: 'Licensed (Pro or higher)',
          3: 'On-prem',
          4: 'No meetings license',
        };
        planType = typeMap[me.data?.type] || `unknown (type=${me.data?.type})`;
        accountEmail = me.data?.email;
      } catch {
        // Non-fatal: credentials are valid even if this lookup fails.
        planType = 'could not determine';
      }

      return { ok: true, accountId: ZOOM_ACCOUNT_ID, planType, accountEmail };
    } catch (error: any) {
      // Surface Zoom's own reason rather than a generic message - the whole
      // point of this check is to say *why* credentials failed.
      const detail =
        error.response?.data?.reason ||
        error.response?.data?.error ||
        error.message;
      logger.error('Zoom credential verification failed:', detail);
      return { ok: false, error: String(detail) };
    }
  }

  /**
   * Create a Zoom meeting
   */
  async createMeeting(options: ZoomMeetingOptions): Promise<ZoomMeeting> {
    try {
      const token = await this.getAccessToken();

      // Default meeting settings for court compliance tracking
      const meetingData = {
        topic: options.topic,
        type: 2, // Scheduled meeting
        start_time: options.startTime?.toISOString() || new Date().toISOString(),
        duration: options.duration,
        timezone: options.timezone || 'America/Los_Angeles',
        agenda: options.agenda || 'Court compliance meeting',
        settings: {
          host_video: true,
          participant_video: true,
          join_before_host: options.settings?.join_before_host ?? true,
          mute_upon_entry: options.settings?.mute_upon_entry ?? false,
          waiting_room: options.settings?.waiting_room ?? false,
          approval_type: options.settings?.approval_type ?? 0, // Auto approve
          audio: 'both', // Telephone and VoIP
          auto_recording: 'cloud', // Record to cloud for compliance
          meeting_authentication: false, // Allow anyone with link to join
        },
        password: options.password || this.generateMeetingPassword(),
      };

      // Create meeting using "me" as the user (requires appropriate permissions)
      const response = await axios.post(
        'https://api.zoom.us/v2/users/me/meetings',
        meetingData,
        {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        }
      );

      // Log meeting creation details for debugging
      logger.info(`Zoom meeting created: ${response.data.id} - ${options.topic}`);
      logger.info(`Meeting duration - Requested: ${options.duration} min, Zoom returned: ${response.data.duration} min`);

      return {
        id: response.data.id.toString(),
        topic: response.data.topic,
        join_url: response.data.join_url,
        start_url: response.data.start_url,
        password: response.data.password,
        start_time: response.data.start_time,
        duration: response.data.duration,
        timezone: response.data.timezone,
        created_at: response.data.created_at,
      };
    } catch (error: any) {
      logger.error('Failed to create Zoom meeting:', error.response?.data || error.message);
      throw new Error(error.response?.data?.message || 'Failed to create Zoom meeting');
    }
  }

  /**
   * Get meeting details
   */
  async getMeeting(meetingId: string): Promise<ZoomMeeting> {
    try {
      const token = await this.getAccessToken();

      const response = await axios.get(
        `https://api.zoom.us/v2/meetings/${meetingId}`,
        {
          headers: {
            'Authorization': `Bearer ${token}`,
          },
        }
      );

      return {
        id: response.data.id.toString(),
        topic: response.data.topic,
        join_url: response.data.join_url,
        start_url: response.data.start_url,
        password: response.data.password,
        start_time: response.data.start_time,
        duration: response.data.duration,
        timezone: response.data.timezone,
        created_at: response.data.created_at,
      };
    } catch (error: any) {
      logger.error('Failed to get Zoom meeting:', error.response?.data || error.message);
      throw new Error('Failed to retrieve Zoom meeting');
    }
  }

  /**
   * Delete a Zoom meeting
   */
  async deleteMeeting(meetingId: string): Promise<void> {
    try {
      const token = await this.getAccessToken();

      await axios.delete(
        `https://api.zoom.us/v2/meetings/${meetingId}`,
        {
          headers: {
            'Authorization': `Bearer ${token}`,
          },
        }
      );

      logger.info(`Zoom meeting deleted: ${meetingId}`);
    } catch (error: any) {
      logger.error('Failed to delete Zoom meeting:', error.response?.data || error.message);
      throw new Error('Failed to delete Zoom meeting');
    }
  }

  /**
   * Generate a random meeting password
   */
  private generateMeetingPassword(): string {
    const chars = '0123456789';
    let password = '';
    for (let i = 0; i < 6; i++) {
      password += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return password;
  }

  /**
   * Create a test meeting for court compliance tracking
   */
  async createTestMeeting(
    courtRepName: string,
    duration: number = 30,
    startInMinutes?: number,
    customTopic?: string,
    startDateTime?: string,
    timezone: string = 'America/Los_Angeles'
  ): Promise<ZoomMeeting> {
    let startTime: Date;

    // Use custom datetime if provided, otherwise use startInMinutes
    if (startDateTime) {
      startTime = new Date(startDateTime);
    } else {
      const now = new Date();
      const minutes = startInMinutes || 2;
      startTime = new Date(now.getTime() + minutes * 60 * 1000);
    }

    return this.createMeeting({
      topic: customTopic || `Test Compliance Meeting - ${courtRepName}`,
      agenda: 'Test meeting for ProofMeet court compliance tracking system',
      duration: duration,
      startTime,
      timezone,
      settings: {
        join_before_host: true,
        waiting_room: false,
        mute_upon_entry: false,
        approval_type: 0,
      },
    });
  }
}

// Export singleton instance
export const zoomService = new ZoomService();

