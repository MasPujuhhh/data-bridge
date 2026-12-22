import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'DataBridge — Database Migration & Merge Control Plane',
  description:
    'Hybrid database migration platform with primary key transformations, foreign key resolution, merge engine, dry-run preview, and post-migration validation.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
