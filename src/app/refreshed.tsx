import { router } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { toast } from '@/components/Toast';
import { useAuth } from '@/lib/auth';
import { useSigning } from '@/lib/signing';

/** Deep-link target for `sonalis://refreshed` (called from a refresh shortcut after BariStore / SideStore refreshes the app). */
export default function RefreshedRoute() {
  const { t } = useTranslation();
  const status = useAuth((s) => s.status);

  useEffect(() => {
    useSigning.getState().markRefreshed();
    toast(t('settings.signingRefreshedToast'));
    if (status === 'signedOut') {
      router.replace('/login');
    } else if (status === 'signedIn' || status === 'offline') {
      router.replace('/');
    }
  }, [status, t]);

  return <View style={{ flex: 1 }} />;
}
