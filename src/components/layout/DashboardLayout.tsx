"use client";

import React from "react";
import { AppSidebar } from "@/components/layout/sidebar";

import { usePathname } from "next/navigation";

interface DashboardLayoutProps {
  children: React.ReactNode;
}

export function DashboardLayout({ children }: DashboardLayoutProps) {
  const pathname = usePathname();

  return (
    <div className="flex h-screen bg-background overflow-hidden">
      <AppSidebar />
      <main
        data-app-scroll-container="main"
        className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden scrollbar-hide"
      >
        <div key={pathname} className="min-w-0">
          {children}
        </div>
      </main>
    </div>
  );
}
