'use client';

import { Button } from '@/components/ui/button';
import Link from 'next/link';

export function EmptyState({
  icon = '📭',
  title = 'No data found',
  description = 'There is nothing to display here.',
  action = null,
}: {
  icon?: string;
  title?: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="bg-white rounded-lg shadow p-12 text-center">
      <div className="text-6xl mb-4">{icon}</div>
      <h3 className="text-2xl font-bold text-gray-900 mb-2">{title}</h3>
      <p className="text-gray-600 mb-6 max-w-sm mx-auto">{description}</p>
      {action || (
        <Button asChild>
          <Link href="/">Go Home</Link>
        </Button>
      )}
    </div>
  );
}
