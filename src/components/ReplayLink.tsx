import { Link } from 'expo-router';
import type { ReactElement } from 'react';
import { tap } from '@/lib/haptics';
import type { StatsPeriod } from '@/lib/stats';

/** Each link registers its own native view so UIKit can return to the exact opener. */
export function ReplayLink({ period, year, children, onOpen }: {
  period: StatsPeriod;
  year: number;
  children: ReactElement;
  onOpen?: () => void;
}) {
  const params = period === 'year' ? { period, year: String(year) } : { period };
  return (
    <Link href={{ pathname: '/wrapped', params }} asChild push onPress={() => { tap(); onOpen?.(); }}>
      <Link.AppleZoom>{children}</Link.AppleZoom>
    </Link>
  );
}
