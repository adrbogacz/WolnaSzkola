import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';

import type { SchoolMessage } from '@/src/librus/types';
import { loadSeenMessageIds, saveSeenMessageIds, type SeenKind } from '@/src/storage';

const CHANNEL = 'messages';

try {
  Notifications.setNotificationHandler({
    handleNotification: async () => {
      const inForeground = AppState.currentState === 'active';
      return {
        shouldShowBanner: !inForeground,
        shouldShowList: !inForeground,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    },
  });
} catch {
  // Web preview or missing native module.
}

export async function ensureNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const existing = await Notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== 'granted') {
      const asked = await Notifications.requestPermissionsAsync();
      status = asked.status;
    }
    if (status !== 'granted') return false;
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: 'Wiadomości',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    return true;
  } catch {
    return false;
  }
}

export const MESSAGES_HREF = '/(tabs)/messages';
export const NOTICES_HREF = '/(tabs)/messages?tab=notice';

export async function notifyNewInboxMessages(
  messages: SchoolMessage[],
  accountId = '',
  accountLabel = '',
): Promise<void> {
  const fresh = await takeFresh(messages, accountId, 'messages');
  if (fresh.length === 0) return;

  const latest = fresh[0];
  const who = fresh.length === 1 ? latest?.sender || 'Nowa wiadomość' : `${fresh.length} nowych wiadomości`;
  const body =
    fresh.length === 1
      ? latest?.topic || 'Nowa wiadomość w dzienniku'
      : fresh
          .slice(0, 3)
          .map((message) => message.topic)
          .filter(Boolean)
          .join(' · ');
  await show(accountLabel ? `${accountLabel}: ${who}` : who, body, MESSAGES_HREF);
}

/** School announcements ("Ogłoszenia"): same rules as the inbox, with their own seen list. */
export async function notifyNewAnnouncements(
  notices: SchoolMessage[],
  accountId = '',
  accountLabel = '',
): Promise<void> {
  const fresh = await takeFresh(notices, accountId, 'notices');
  if (fresh.length === 0) return;

  const what = fresh.length === 1 ? 'Nowe ogłoszenie' : `${fresh.length} ${noticePlural(fresh.length)}`;
  const body =
    fresh.length === 1
      ? fresh[0]?.topic || 'Nowe ogłoszenie w dzienniku'
      : fresh
          .slice(0, 3)
          .map((notice) => notice.topic)
          .filter(Boolean)
          .join(' · ');
  await show(accountLabel ? `${accountLabel}: ${what}` : what, body, NOTICES_HREF);
}

function noticePlural(count: number): string {
  const tens = count % 100;
  const units = count % 10;
  return units >= 2 && units <= 4 && (tens < 12 || tens > 14) ? 'nowe ogłoszenia' : 'nowych ogłoszeń';
}

/**
 * Records the ids and returns the items not seen before. Returns nothing on the first sync, when
 * the list switched source (no id in common), or while the app is open.
 */
async function takeFresh(items: SchoolMessage[], accountId: string, kind: SeenKind): Promise<SchoolMessage[]> {
  if (Platform.OS === 'web') return [];

  const ids = items.map((item) => item.id).filter(Boolean);
  if (ids.length === 0) return [];
  const previous = await loadSeenMessageIds(accountId, kind);
  if (previous.length === 0) {
    await saveSeenMessageIds(ids, accountId, kind);
    return [];
  }

  const seen = new Set(previous);
  // No id in common: the inbox switched source (wiadomosci "w-123" vs synergia "5-123" numbering),
  // not 50 new messages at once. Start over from this list instead of notifying about all of it.
  if (!ids.some((id) => seen.has(id))) {
    await saveSeenMessageIds(ids, accountId, kind);
    return [];
  }
  const fresh = items.filter((item) => item.id && !seen.has(item.id));
  await saveSeenMessageIds([...new Set([...previous, ...ids])].slice(-200), accountId, kind);
  if (AppState.currentState === 'active') return [];
  return fresh;
}

async function show(title: string, body: string, href: string): Promise<void> {
  try {
    await Notifications.scheduleNotificationAsync({
      content: { title, body, data: { href } },
      trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
    });
  } catch {
    // Missing native module or permission.
  }
}

/** Opens the screen a tapped notification points to (its data.href), the inbox by default. */
export function subscribeNotificationNavigation(open: (href: string) => void): () => void {
  if (Platform.OS === 'web') return () => undefined;

  const target = (response: Notifications.NotificationResponse | null | undefined): string => {
    const href = response?.notification.request.content.data?.href;
    return href === NOTICES_HREF ? NOTICES_HREF : MESSAGES_HREF;
  };

  const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
    open(target(response));
  });

  try {
    const response = Notifications.getLastNotificationResponse();
    if (response) {
      open(target(response));
      Notifications.clearLastNotificationResponse();
    }
  } catch {
    // Missing native module.
  }

  return () => subscription.remove();
}
