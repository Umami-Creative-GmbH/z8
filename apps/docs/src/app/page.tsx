import { redirect } from 'next/navigation';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'offdot.time Docs',
  description: 'Documentation for offdot.time time tracking, desktop workflows, and technical operations.',
};

export default function HomePage() {
  redirect('/docs');
}
