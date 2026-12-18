/**
 * Activity Monitor Component - TIER 2 ENHANCED
 * Tracks detailed user engagement and sends enriched heartbeats to backend
 * This verifies the participant is actually present and engaged during the meeting
 * 
 * Enhanced Features:
 * - Tab focus tracking
 * - Separate mouse/keyboard activity
 * - Device fingerprinting
 * - Audio/video status (when available)
 * - Engagement scoring
 */

import { useEffect, useRef, useState } from 'react';
import { Box, Chip } from '@mui/material';
import { FiberManualRecord } from '@mui/icons-material';
import { authServiceV2 } from '../services/authService-v2';

interface ActivityMonitorProps {
  attendanceId: string;
  onActivityChange?: (isActive: boolean) => void;
  initialCameraStatus?: boolean; // Allow parent to specify camera status
  initialAudioStatus?: boolean;  // Allow parent to specify audio status
}

interface EnhancedActivityData {
  mouseActivity: number;
  tabFocusTime: number;
  lastMouseMove: number;
}

const ActivityMonitor: React.FC<ActivityMonitorProps> = ({
  attendanceId,
  onActivityChange,
  initialCameraStatus = true,  // Default to true - assume camera is on
  initialAudioStatus = true,   // Default to true - assume audio is on
}) => {
  const [isActive, setIsActive] = useState(true);
  const [lastActivityTime, setLastActivityTime] = useState(Date.now());
  const [tabFocused, setTabFocused] = useState(!document.hidden);
  const [cameraOn] = useState(initialCameraStatus);
  const [audioOn] = useState(initialAudioStatus);
  const [deviceId] = useState(() => {
    // Generate or retrieve persistent device ID
    let id = localStorage.getItem('deviceId');
    if (!id) {
      id = `device-${Math.random().toString(36).substring(2, 15)}`;
      localStorage.setItem('deviceId', id);
    }
    return id;
  });
  
  const heartbeatInterval = useRef<NodeJS.Timeout | null>(null);
  const activityCheckInterval = useRef<NodeJS.Timeout | null>(null);
  const activityThrottle = useRef<NodeJS.Timeout | null>(null);
  const isCurrentlyInMeeting = useRef<boolean>(true); // Track if user is currently in meeting
  const lastWindowState = useRef<boolean>(!document.hidden);
  
  // Enhanced activity tracking (Tier 2)
  const activityData = useRef<EnhancedActivityData>({
    mouseActivity: 0,
    tabFocusTime: 0,
    lastMouseMove: Date.now(),
  });

  // Configuration
  const IDLE_THRESHOLD = 120000; // 2 minutes of no activity = idle
  const HEARTBEAT_INTERVAL = 30000; // Send heartbeat every 30 seconds
  const ACTIVITY_THROTTLE_MS = 2000; // Throttle activity events to every 2 seconds
  // WINDOW_HIDDEN_THRESHOLD removed 2026-12-17. It was 5 seconds: glancing at
  // another window for five seconds recorded the participant as having left
  // the meeting. Presence is now established by heartbeat continuity instead.

  // Latest values, readable from effects that must not re-run when they
  // change. Declared before the effects below, which read them.
  //
  // A parent passing an inline arrow function for onActivityChange would
  // otherwise rebind every window listener on each of its own renders.
  const onActivityChangeRef = useRef(onActivityChange);
  const lastActivityRef = useRef(lastActivityTime);
  const isActiveRef = useRef(isActive);

  useEffect(() => {
    onActivityChangeRef.current = onActivityChange;
  }, [onActivityChange]);
  useEffect(() => {
    lastActivityRef.current = lastActivityTime;
  }, [lastActivityTime]);
  useEffect(() => {
    isActiveRef.current = isActive;
  }, [isActive]);

  /**
   * Track user activity.
   *
   * Binds window listeners ONCE. This previously depended on isActive, so
   * every idle/active transition tore down and re-added four window
   * listeners and two intervals. Combined with the idle check below - which
   * rebuilt on every mouse move - the component churned timers and listeners
   * continuously for the length of a meeting.
   */
  useEffect(() => {
    const updateActivity = () => {
      setLastActivityTime(Date.now());
      if (!isActiveRef.current) {
        setIsActive(true);
        onActivityChangeRef.current?.(true);
      }
    };

    // Track mouse activity separately and send to backend
    const handleMouseActivity = (event?: MouseEvent) => {
      activityData.current.mouseActivity++;
      activityData.current.lastMouseMove = Date.now();
      updateActivity();
      
      // Throttle activity event sending
      if (activityThrottle.current === null) {
        activityThrottle.current = setTimeout(async () => {
          try {
            const result = await authServiceV2.trackActivity(attendanceId, 'MOUSE_MOVE', {
              x: event?.clientX,
              y: event?.clientY,
              timestamp: new Date().toISOString(),
            });
            if (!result.success) {
              console.error('❌ Failed to track mouse activity:', result.error);
            } else {
              console.debug('✅ Mouse activity tracked');
            }
          } catch (error: any) {
            console.error('❌ Error tracking mouse activity:', error?.message || error);
          }
          activityThrottle.current = null;
        }, ACTIVITY_THROTTLE_MS);
      }
    };

    // Keyboard tracking removed - not needed for court compliance

    // Listen to user interactions
    window.addEventListener('mousemove', handleMouseActivity);
    // Track clicks and scrolls leniently (only update activity, don't send detailed events)
    window.addEventListener('mousedown', handleMouseActivity);
    window.addEventListener('scroll', updateActivity);
    window.addEventListener('touchstart', updateActivity);

    /**
     * Track tab visibility for reporting only.
     *
     * This deliberately NO LONGER records leave/rejoin events.
     *
     * Hiding the tab was treated as leaving the meeting - but backgrounding
     * this tab is exactly what participants are instructed to do while they
     * attend on Zoom. The app told people to background it and then recorded
     * them as absent for doing so.
     *
     * Observed in production on 2026-12-17: a participant who attended a full
     * 62-minute meeting switched to his Zoom window 16 minutes in and was
     * recorded as having left for the following 63 minutes.
     *
     * Presence is established by heartbeats continuing to arrive, which they
     * do while hidden (throttled to roughly once a minute). A prolonged
     * absence of heartbeats is the real signal that someone has gone, and
     * that is measured server-side in calculateActivityDurations.
     */
    const handleVisibilityChange = () => {
      const isNowVisible = !document.hidden;
      setTabFocused(isNowVisible);
      lastWindowState.current = isNowVisible;
      if (isNowVisible) {
        updateActivity();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Track tab focus time
    const focusTimeInterval = setInterval(() => {
      if (!document.hidden) {
        activityData.current.tabFocusTime += 1000; // Add 1 second
      }
    }, 1000);

    // Cleanup
    return () => {
      window.removeEventListener('mousemove', handleMouseActivity);
      window.removeEventListener('mousedown', handleMouseActivity);
      window.removeEventListener('scroll', updateActivity);
      window.removeEventListener('touchstart', updateActivity);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearInterval(focusTimeInterval);
      if (activityThrottle.current) {
        clearTimeout(activityThrottle.current);
      }
    };
  }, [attendanceId]);

  /**
   * Check for idle state.
   *
   * Runs ONCE for the life of the component. It previously depended on
   * lastActivityTime, which updates on every mouse movement - up to once
   * every two seconds - so this interval was destroyed and recreated
   * thousands of times across a meeting.
   *
   * A tester reported Zoom freezing on the two nights he used ProofMeet and
   * on no other occasion. Continuous timer churn in a background tab for 80
   * minutes is a plausible cause, and is worth removing regardless: an
   * attendance monitor must not degrade the meeting it is monitoring.
   */
  useEffect(() => {
    activityCheckInterval.current = setInterval(() => {
      const timeSinceActivity = Date.now() - lastActivityRef.current;
      const shouldBeActive = timeSinceActivity < IDLE_THRESHOLD;

      if (shouldBeActive !== isActiveRef.current) {
        setIsActive(shouldBeActive);
        onActivityChangeRef.current?.(shouldBeActive);
      }
    }, 5000); // Check every 5 seconds

    return () => {
      if (activityCheckInterval.current) {
        clearInterval(activityCheckInterval.current);
      }
    };
  }, []);

  // Send heartbeat to backend - ENHANCED (Tier 2)
  // Uses new track-activity endpoint for consistent activity tracking
  useEffect(() => {
    const sendHeartbeat = async () => {
      try {
        // Enhanced metadata for Tier 2 fraud detection
        const now = Date.now();
        const metadata = {
          timestamp: new Date().toISOString(),
          pageVisible: !document.hidden,
          tabFocused,
          timeSinceLastActivity: now - lastActivityTime,
          // Mouse tracking only
          mouseMovement: now - activityData.current.lastMouseMove < 30000,
          // Engagement metrics
          mouseActivityCount: activityData.current.mouseActivity,
          tabFocusTimeMs: activityData.current.tabFocusTime,
          // Device fingerprinting
          deviceId,
          // Audio/video status (from user confirmation or detection)
          audioActive: audioOn,
          videoActive: cameraOn,
          // Meeting state
          inMeeting: isCurrentlyInMeeting.current,
        };
        
        // Send activity status via new track-activity endpoint
        await authServiceV2.trackActivity(
          attendanceId,
          isActive ? 'ACTIVE' : 'IDLE',
          metadata
        );

        console.log(`💓 Enhanced heartbeat sent: ${isActive ? 'ACTIVE' : 'IDLE'}`, {
          mouse: metadata.mouseActivityCount,
          focusTime: `${Math.round(metadata.tabFocusTimeMs / 1000)}s`,
          video: cameraOn ? 'ON' : 'OFF',
          audio: audioOn ? 'ON' : 'OFF',
          inMeeting: isCurrentlyInMeeting.current,
        });
        
        // Reset counters after sending
        activityData.current.mouseActivity = 0;
      } catch (error: any) {
        console.error('❌ Failed to send activity heartbeat:', error?.message || error);
        console.error('❌ Full error:', error);
      }
    };

    // Send initial heartbeat
    sendHeartbeat();

    // Set up interval for recurring heartbeats
    heartbeatInterval.current = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL);

    return () => {
      if (heartbeatInterval.current) {
        clearInterval(heartbeatInterval.current);
      }
    };
  }, [attendanceId]); // CRITICAL FIX: Only restart heartbeat when attendanceId changes
  // Do NOT include isActive, lastActivityTime, etc. - those are READ inside sendHeartbeat()
  // Including them causes useEffect to re-run on every mouse move, sending duplicate heartbeats!

  // Note: Auto-leave detection removed - relies on server-side auto-completion
  // The scheduler will automatically complete meetings after their scheduled window ends
  // This ensures reliable processing even if user closes browser/Zoom abruptly

  // Warn if user is about to become idle
  useEffect(() => {
    const timeSinceActivity = Date.now() - lastActivityTime;
    const timeUntilIdle = IDLE_THRESHOLD - timeSinceActivity;

    if (timeUntilIdle < 30000 && timeUntilIdle > 0 && isActive) {
      console.warn(`⚠️ User will be marked idle in ${Math.floor(timeUntilIdle / 1000)} seconds`);
    }
  }, []);

  return (
    <Box
      sx={{
        position: 'fixed',
        top: 16,
        right: 16,
        zIndex: 1000,
      }}
    >
      <Chip
        icon={<FiberManualRecord />}
        label={
          isActive 
            ? (tabFocused ? 'Tracking Active' : 'Active (Background)') 
            : 'Idle Detected'
        }
        color={isActive ? (tabFocused ? 'success' : 'info') : 'warning'}
        size="small"
        sx={{
          animation: isActive && tabFocused ? 'pulse 2s infinite' : 'none',
          '@keyframes pulse': {
            '0%': { opacity: 1 },
            '50%': { opacity: 0.7 },
            '100%': { opacity: 1 },
          },
        }}
      />
    </Box>
  );
};

export default ActivityMonitor;

