
"use client";

import React, { useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  Layers,
  CheckSquare,
  BarChart3,
  LogOut,
  Search,
  X,
  Table as TableIcon,
  LayoutList,
  Calendar,
  Gauge,
  Settings,
  ShieldCheck,
  Activity,
  Building2,
  Send,
  ClipboardCheck
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useLuminaStore } from '@/lib/store';
import { useAuth } from '@/context/AuthContext';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { NotificationBell } from '@/components/layout/notifications';
import { getActiveUserScopeId } from '@/lib/page-state';

interface NavItem {
  label: string;
  icon: React.ElementType;
  href: string;
  permission?: string;
  roles?: string[];
}

interface NavSection {
  title: string;
  items: NavItem[];
}

export function AppSidebar({ activePath }: { activePath?: string } = {}) {
  const pathname = usePathname();
  const router = useRouter();
  const { currentUser } = useLuminaStore();
  const { role: authRole, logout } = useAuth();
  const [searchQuery, setSearchQueryState] = useState('');
  const navRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    try {
      const uid = getActiveUserScopeId();
      if (uid === 'anon') return;
      const savedQuery = window.sessionStorage.getItem(`vfx-erp-sidebar:v1:${uid}:search`);
      if (savedQuery !== null) setSearchQueryState(savedQuery);
      const savedScroll = window.sessionStorage.getItem(`vfx-erp-sidebar:v1:${uid}:scroll`);
      if (savedScroll !== null && navRef.current) {
        const y = Number(savedScroll);
        if (Number.isFinite(y) && y > 0) navRef.current.scrollTop = y;
      }
    } catch {}
  }, []);

  const setSearchQuery = (val: string) => {
    setSearchQueryState(val);
    try {
      const uid = getActiveUserScopeId();
      if (uid === 'anon') return;
      if (val) window.sessionStorage.setItem(`vfx-erp-sidebar:v1:${uid}:search`, val);
      else window.sessionStorage.removeItem(`vfx-erp-sidebar:v1:${uid}:search`);
    } catch {}
  };

  const displayName =
    currentUser?.name ??
    currentUser?.fullName ??
    currentUser?.username ??
    currentUser?.displayName ??
    'User';
  const avatarInitial = displayName.charAt(0).toUpperCase();

  const effectiveRole = (currentUser as any)?.roleName || (currentUser as any)?.role || authRole || '';
  const isLeaveManagerRole = [
    'Super Admin',
    'Admin',
    'Production Head',
    'Project Manager',
    'Department Supervisor',
    'Team Lead',
    'Lead',
  ].includes(effectiveRole);

  const navSections: NavSection[] = [
    {
      title: 'MAIN',
      items: [
        { label: 'Dashboard', icon: LayoutDashboard, href: '/dashboard', permission: 'dashboard.view' },
        { label: 'Projects', icon: Layers, href: '/projects', permission: 'projects.view' },
        { label: 'Bid Sheet Import', icon: TableIcon, href: '/import', permission: 'projects.view' },
      ],
    },
    {
      title: 'PRODUCTION',
      items: [
        { label: 'My Tasks', icon: CheckSquare, href: '/tasks', permission: 'tasks.view' },
        { label: 'Review Queue', icon: CheckSquare, href: '/reviews', roles: ['Super Admin', 'Admin', 'Production Head', 'Project Manager', 'Department Supervisor', 'Team Lead', 'Lead', 'QC Artist', 'Artist'] },
        { label: 'Department Task', icon: LayoutList, href: '/department-queue', permission: 'departments.view' },
        { label: 'Department Progress', icon: Gauge, href: '/department-progress', permission: 'workspace.production_head' },
        { label: 'Artist Monitoring', icon: Activity, href: '/artist-monitoring', roles: ['Super Admin', 'Admin', 'Production Head', 'Team Lead', 'Lead'] },
      ],
    },
    {
      title: 'REPORTS',
      items: [
        { label: 'Analytics', icon: BarChart3, href: '/analytics', permission: 'reports.view' },
        {
          label: 'Reports',
          icon: Gauge,
          href: '/resource-reports',
          permission: 'reports.view',
          roles: [
            'Super Admin',
            'Admin',
            'Production Head',
            'Project Manager',
            'Department Supervisor',
            'Team Lead',
            'Lead',
          ],
        },
      ],
    },
    {
      title: 'ADMIN / SYSTEM',
      items: [
        { label: 'Staff Directory', icon: ShieldCheck, href: '/users', permission: 'users.view' },
        {
          label: isLeaveManagerRole ? 'Leave Management' : 'Leave Requests',
          icon: Calendar,
          href: '/leaves',
          permission: 'leave.view',
          roles: [
            'Super Admin',
            'Admin',
            'Production Head',
            'Project Manager',
            'Department Supervisor',
            'Team Lead',
            'Lead',
            'Artist',
            'QC Artist',
          ],
        },
      ],
    },
  ];

  // Get user's permissions from context/store
  const userPermissions = (currentUser as any)?.permissions || [];

  const isItemVisible = (item: NavItem) => {
    if (item.href === '/resource-reports' && (effectiveRole === 'Artist' || effectiveRole === 'QC Artist')) {
      return false;
    }
    if (searchQuery.trim() !== '') {
      if (!item.label.toLowerCase().includes(searchQuery.toLowerCase())) {
        return false;
      }
    }
    if (item.roles && item.roles.length > 0 && item.permission) {
      if (item.roles.length === 1 && item.roles[0] === 'Super Admin') {
        return effectiveRole === 'Super Admin';
      }
      return (
        effectiveRole === 'Super Admin' ||
        effectiveRole === 'Admin' ||
        item.roles.includes(effectiveRole) ||
        userPermissions.includes(item.permission)
      );
    }
    if (item.roles && item.roles.length > 0) {
      return item.roles.includes(effectiveRole);
    }
    if (!item.permission) return true;
    if (effectiveRole === 'Super Admin' || effectiveRole === 'Admin') return true;
    return userPermissions.includes(item.permission);
  };

  return (
    <div className="flex flex-col sticky top-0 h-screen w-64 bg-sidebar text-sidebar-foreground border-r border-sidebar-border overflow-hidden shrink-0 select-none z-30">
      {/* Top Logo */}
      <div className="p-5 flex items-center justify-between border-b border-sidebar-border/40 shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 bg-sidebar-accent rounded-md flex items-center justify-center shadow-md overflow-hidden p-1">
            <img src="/favicon.ico" alt="SM Rolling FX Logo" className="w-full h-full object-contain" />
          </div>
          <span className="font-headline text-base tracking-tight text-white uppercase font-bold">
            SM ROLLING FX
          </span>
        </div>
      </div>

      {/* Search Input */}
      <div className="px-4 pt-4 pb-2 shrink-0">
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search..."
            className="w-full bg-sidebar-accent/70 border border-sidebar-border/30 rounded-md py-2 pl-9 pr-8 text-sm text-white placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-crimson transition-all duration-200"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear sidebar search"
              className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Navigation Sections */}
      <nav
        ref={navRef}
        onScroll={(e) => {
          try {
            const uid = getActiveUserScopeId();
            if (uid !== 'anon') {
              window.sessionStorage.setItem(`vfx-erp-sidebar:v1:${uid}:scroll`, String(e.currentTarget.scrollTop));
            }
          } catch {}
        }}
        className="flex-1 px-3 py-3 space-y-6 overflow-y-auto scrollbar-hide"
      >
        {navSections.map((section) => {
          const visibleItems = section.items.filter(isItemVisible);
          if (visibleItems.length === 0) return null;

          return (
            <div key={section.title} className="space-y-1">
              <div className="px-3 text-[11px] font-semibold text-muted-foreground/70 uppercase tracking-wider mb-2">
                {section.title}
              </div>
              {visibleItems.map((item) => {
                const navigationPath = activePath || pathname;
                const isActive = navigationPath === item.href || (item.href !== '/dashboard' && navigationPath?.startsWith(item.href + '/'));
                return (
                  <Link key={item.href + item.label} href={item.href}>
                    <span
                      className={cn(
                        "flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-all duration-200 group font-medium hover:translate-x-1 active:scale-[0.97]",
                        isActive
                          ? "bg-sidebar-accent text-white shadow-sm"
                          : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-white"
                      )}
                    >
                      <item.icon
                        className={cn(
                          "w-4 h-4 transition-fast shrink-0",
                          isActive
                            ? "text-crimson"
                            : "text-muted-foreground group-hover:text-crimson"
                        )}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>

      {/* Bottom User Section */}
      <div className="mt-auto p-4 border-t border-sidebar-border/40 bg-sidebar-accent/30">
        <div className="flex items-center justify-between p-2 rounded-md transition-all duration-200 hover:bg-sidebar-accent/80 group mb-3">
          <Link href="/settings" title="Profile & Settings" className="flex-1 overflow-hidden">
            <div className="flex items-center gap-3">
              <Avatar className="h-8 w-8 border border-sidebar-border shrink-0">
                <AvatarImage src={currentUser?.avatarUrl || undefined} />
                <AvatarFallback className="text-xs font-semibold bg-crimson text-white">{avatarInitial}</AvatarFallback>
              </Avatar>
              <div className="flex flex-col overflow-hidden">
                <span className="text-sm font-medium text-white truncate group-hover:text-crimson transition-colors">
                  {displayName}
                </span>
                <span className="text-[10px] text-crimson font-bold uppercase tracking-wider truncate">
                  {authRole}
                </span>
              </div>
            </div>
          </Link>
          <div className="flex items-center gap-1 shrink-0">
            <NotificationBell />
            <Link href="/settings">
              <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground group-hover:text-white transition-colors">
                <Settings className="w-4 h-4 shrink-0" />
              </Button>
            </Link>
          </div>
        </div>

        <Button
          variant="ghost"
          className="w-full justify-start text-muted-foreground hover:text-white hover:bg-sidebar-accent transition-all duration-200 active:scale-[0.97] p-2 h-auto text-xs font-medium"
          onClick={() => {
            logout();
            router.replace("/login");
          }}
        >
          <LogOut className="w-4 h-4 mr-2" /> Sign Out
        </Button>
      </div>
    </div>
  );
}

