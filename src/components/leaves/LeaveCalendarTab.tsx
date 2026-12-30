"use client";

import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Calendar as CalendarIcon, Plus, Sparkles, UserCheck } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { LeaveRecord, StudioHoliday } from '@/lib/types';

interface LeaveCalendarTabProps {
  month: number;
  year: number;
  onChangeMonth: (month: number, year: number) => void;
  leaves: LeaveRecord[];
  holidays: StudioHoliday[];
  weeklyOffDays?: number[];
  loading: boolean;
  onApplyForDate?: (ymd: string) => void;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function toYmd(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function getLeaveChipClass(leave: LeaveRecord): string {
  if (leave.status === 'Approved') {
    if (leave.dayPortion === 'FIRST_HALF' || leave.dayPortion === 'SECOND_HALF') {
      return 'bg-teal-500/20 text-teal-200 border-teal-500/40';
    }
    return 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40';
  }
  if (leave.status === 'Pending') {
    return 'bg-amber-500/20 text-amber-200 border-amber-500/40';
  }
  if (leave.status === 'Rejected') {
    return 'bg-red-500/15 text-red-300/80 border-red-500/30 line-through';
  }
  return 'bg-zinc-700/40 text-zinc-400 border-zinc-600/40 line-through';
}

function getHolidayChipClass(hol: StudioHoliday): string {
  if (hol.status === 'Cancelled') {
    return 'bg-zinc-800/70 text-zinc-400 border-zinc-600/40 line-through';
  }
  if (hol.status === 'Draft') {
    return 'bg-purple-500/20 text-purple-200 border-purple-500/40';
  }
  if (hol.dayPortion === 'FIRST_HALF' || hol.dayPortion === 'SECOND_HALF') {
    return 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40';
  }
  return 'bg-sky-500/25 text-sky-100 border-sky-400/50';
}

export function LeaveCalendarTab({
  month,
  year,
  onChangeMonth,
  leaves,
  holidays,
  weeklyOffDays,
  loading,
  onApplyForDate,
}: LeaveCalendarTabProps) {
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const weeklyOffSet = useMemo(
    () => new Set(weeklyOffDays && weeklyOffDays.length > 0 ? weeklyOffDays : [0]),
    [weeklyOffDays]
  );

  const todayYmd = useMemo(() => {
    const now = new Date();
    const ist = new Date(now.getTime() + 330 * 60000);
    return ist.toISOString().slice(0, 10);
  }, []);

  const cells = useMemo(() => {
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const firstUtcDay = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
    const leadingEmpty = (firstUtcDay + 6) % 7; // Mon=0..Sun=6
    const result: Array<{ day: number | null; ymd: string | null; isSunday: boolean }> = [];

    for (let i = 0; i < leadingEmpty; i++) {
      result.push({ day: null, ymd: null, isSunday: false });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = toYmd(year, month, d);
      const dow = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
      result.push({ day: d, ymd, isSunday: weeklyOffSet.has(dow) });
    }
    while (result.length % 7 !== 0) {
      result.push({ day: null, ymd: null, isSunday: false });
    }
    return result;
  }, [month, year]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, { leaves: LeaveRecord[]; holidays: StudioHoliday[] }>();
    const ensure = (ymd: string) => {
      if (!map.has(ymd)) map.set(ymd, { leaves: [], holidays: [] });
      return map.get(ymd)!;
    };

    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const monthStart = toYmd(year, month, 1);
    const monthEnd = toYmd(year, month, daysInMonth);

    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = toYmd(year, month, d);
      for (const h of holidays) {
        if (h.startDate <= ymd && h.endDate >= ymd) {
          ensure(ymd).holidays.push(h);
        }
      }
      for (const lv of leaves) {
        if (lv.startDate <= ymd && lv.endDate >= ymd) {
          ensure(ymd).leaves.push(lv);
        }
      }
    }

    void monthStart;
    void monthEnd;
    return map;
  }, [holidays, leaves, month, year]);

  const handlePrev = () => {
    if (month === 1) onChangeMonth(12, year - 1);
    else onChangeMonth(month - 1, year);
  };

  const handleNext = () => {
    if (month === 12) onChangeMonth(1, year + 1);
    else onChangeMonth(month + 1, year);
  };

  const handleToday = () => {
    const [y, m] = todayYmd.split('-').map(Number);
    onChangeMonth(m, y);
  };

  const selectedDayEvents = selectedDay
    ? eventsByDay.get(selectedDay) || { leaves: [], holidays: [] }
    : { leaves: [], holidays: [] };

  return (
    <Card className="bg-card border border-sidebar-border p-4 md:p-5 space-y-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <CalendarIcon className="w-5 h-5 text-crimson shrink-0" />
          <div>
            <h3 className="text-base font-bold text-white">
              {MONTH_NAMES[month - 1]} {year} — Leave &amp; Holiday Calendar
            </h3>
            <p className="text-xs text-muted-foreground">
              Click any date to inspect team leave coverage, half-day portions, and studio holidays.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={handlePrev} className="border-sidebar-border h-8 px-2.5">
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <Button variant="outline" size="sm" onClick={handleToday} className="border-sidebar-border h-8 px-3 text-xs">
            Today
          </Button>
          <Button variant="outline" size="sm" onClick={handleNext} className="border-sidebar-border h-8 px-2.5">
            <ChevronRight className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Color-coded Legend */}
      <div className="flex flex-wrap items-center gap-2 text-[11px] bg-black/25 border border-sidebar-border/70 rounded-lg px-3 py-2">
        <span className="text-muted-foreground font-semibold mr-1">Legend:</span>
        <Badge variant="outline" className="bg-emerald-500/20 text-emerald-200 border-emerald-500/40 text-[10px]">
          Approved (Full Day)
        </Badge>
        <Badge variant="outline" className="bg-teal-500/20 text-teal-200 border-teal-500/40 text-[10px]">
          Approved (1st / 2nd Half)
        </Badge>
        <Badge variant="outline" className="bg-amber-500/20 text-amber-200 border-amber-500/40 text-[10px]">
          Pending
        </Badge>
        <Badge variant="outline" className="bg-sky-500/25 text-sky-100 border-sky-400/50 text-[10px]">
          Studio Holiday
        </Badge>
        <Badge variant="outline" className="bg-red-500/15 text-red-300/80 border-red-500/30 text-[10px]">
          Rejected / Cancelled
        </Badge>
        <span className="ml-auto text-muted-foreground italic hidden sm:inline">Sundays: Weekly Studio Off</span>
      </div>

      {loading ? (
        <div className="h-72 flex items-center justify-center text-sm text-muted-foreground">
          Loading calendar schedule...
        </div>
      ) : (
        <div className="overflow-x-auto">
          <div className="min-w-[740px]">
            <div className="grid grid-cols-7 gap-1.5 mb-1.5">
              {WEEKDAY_HEADERS.map((wd) => (
                <div
                  key={wd}
                  className={cn(
                    'text-center text-[11px] font-bold uppercase tracking-wider py-1.5 rounded bg-black/30 border border-sidebar-border/60',
                    wd === 'Sun' ? 'text-zinc-500' : 'text-zinc-300'
                  )}
                >
                  {wd}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1.5">
              {cells.map((cell, idx) => {
                if (!cell.day || !cell.ymd) {
                  return <div key={`empty-${idx}`} className="min-h-[104px] rounded-md bg-black/15 border border-sidebar-border/30" />;
                }
                const dayData = eventsByDay.get(cell.ymd);
                const dayHolidays = dayData?.holidays || [];
                const dayLeaves = dayData?.leaves || [];
                const isToday = cell.ymd === todayYmd;
                const hasPublishedHoliday = dayHolidays.some((h) => h.status === 'Published');

                return (
                  <button
                    key={cell.ymd}
                    type="button"
                    onClick={() => setSelectedDay(cell.ymd)}
                    className={cn(
                      'min-h-[104px] rounded-md border p-1.5 text-left transition-colors flex flex-col justify-start gap-1 hover:border-crimson/60',
                      cell.isSunday
                        ? 'bg-zinc-900/50 border-sidebar-border/40 text-zinc-500'
                        : hasPublishedHoliday
                          ? 'bg-sky-950/35 border-sky-500/40'
                          : 'bg-black/30 border-sidebar-border/80',
                      isToday && 'ring-1 ring-crimson border-crimson/70'
                    )}
                  >
                    <div className="flex items-center justify-between w-full">
                      <span
                        className={cn(
                          'text-xs font-bold font-mono px-1.5 py-0.5 rounded',
                          isToday ? 'bg-crimson text-white' : cell.isSunday ? 'text-zinc-500' : 'text-zinc-200'
                        )}
                      >
                        {cell.day}
                      </span>
                      {(dayHolidays.length > 0 || dayLeaves.length > 0) ? (
                        <span className="text-[10px] text-muted-foreground font-mono">
                          {dayHolidays.length > 0 ? `${dayHolidays.length}H ` : ''}
                          {dayLeaves.length > 0 ? `${dayLeaves.length}L` : ''}
                        </span>
                      ) : cell.isSunday ? (
                        <span className="text-[9px] text-violet-300 font-semibold uppercase">Weekly Off</span>
                      ) : null}
                    </div>

                    <div className="space-y-1 w-full overflow-hidden">
                      {dayHolidays.slice(0, 1).map((h) => (
                        <div
                          key={`hol-${h.id}`}
                          className={cn(
                            'text-[10px] font-medium px-1.5 py-0.5 rounded border truncate flex items-center gap-1',
                            getHolidayChipClass(h)
                          )}
                          title={`${h.name} (${h.dayPortionLabel}) [${h.status}]`}
                        >
                          <Sparkles className="w-2.5 h-2.5 shrink-0" />
                          <span className="truncate">{h.name}</span>
                        </div>
                      ))}

                      {dayLeaves.slice(0, dayHolidays.length > 0 ? 2 : 3).map((lv) => (
                        <div
                          key={`lv-${lv.id}`}
                          className={cn('text-[10px] px-1.5 py-0.5 rounded border truncate', getLeaveChipClass(lv))}
                          title={`${lv.userName} • ${lv.type} • ${lv.dayPortionLabel} • ${lv.status}`}
                        >
                          <span className="font-semibold">{lv.userName.split(' ')[0]}</span>
                          {lv.dayPortion !== 'FULL_DAY' && (
                            <span className="opacity-85 ml-1">({lv.dayPortion === 'FIRST_HALF' ? '1H' : '2H'})</span>
                          )}
                        </div>
                      ))}

                      {dayLeaves.length > (dayHolidays.length > 0 ? 2 : 3) && (
                        <div className="text-[10px] text-muted-foreground pl-1 font-medium">
                          +{dayLeaves.length - (dayHolidays.length > 0 ? 2 : 3)} more
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Day Detail Modal */}
      <Dialog open={Boolean(selectedDay)} onOpenChange={(open) => !open && setSelectedDay(null)}>
        <DialogContent className="bg-card border-sidebar-border text-white max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-crimson" />
              Schedule Details — {selectedDay}
            </DialogTitle>
            <DialogDescription>
              Published studio holidays and approved/pending leave coverage for this date.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
            <div className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> Studio Holidays ({selectedDayEvents.holidays.length})
              </h4>
              {selectedDayEvents.holidays.length === 0 ? (
                <p className="text-xs text-muted-foreground bg-black/20 rounded p-2.5 border border-sidebar-border/60">
                  No studio holiday scheduled for this date.
                </p>
              ) : (
                selectedDayEvents.holidays.map((h) => (
                  <div key={h.id} className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm text-sky-100">{h.name}</span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline" className="text-[10px] border-sky-400/50 text-sky-200">
                          {h.dayPortionLabel}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] border-white/20">
                          {h.status}
                        </Badge>
                      </div>
                    </div>
                    {h.description && <p className="text-xs text-sky-200/80">{h.description}</p>}
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5" /> Employee Leaves ({selectedDayEvents.leaves.length})
              </h4>
              {selectedDayEvents.leaves.length === 0 ? (
                <p className="text-xs text-muted-foreground bg-black/20 rounded p-2.5 border border-sidebar-border/60">
                  No employee leave entries on this date within your scope.
                </p>
              ) : (
                selectedDayEvents.leaves.map((lv) => (
                  <div key={lv.id} className="rounded-lg border border-sidebar-border bg-black/30 p-3 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-sm text-white">{lv.userName}</span>
                        <span className="text-xs text-muted-foreground ml-2">
                          {lv.departmentName} {lv.employeeCode ? `• ${lv.employeeCode}` : ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline" className={cn('text-[10px]', getLeaveChipClass(lv))}>
                          {lv.status}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] border-sidebar-border text-zinc-200">
                          {lv.dayPortionLabel}
                        </Badge>
                      </div>
                    </div>
                    <p className="text-xs text-zinc-300">
                      <span className="text-muted-foreground">{lv.type}</span> • {lv.startDate} → {lv.endDate} ({lv.totalDays}d)
                    </p>
                    <p className="text-xs text-muted-foreground">Reason: {lv.reason}</p>
                    {lv.remarks && <p className="text-[11px] text-amber-300/90">Review Note: {lv.remarks}</p>}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-sidebar-border">
            {selectedDay && onApplyForDate && (
              <Button
                size="sm"
                onClick={() => {
                  const ymd = selectedDay;
                  setSelectedDay(null);
                  onApplyForDate(ymd);
                }}
                className="bg-crimson hover:bg-crimson/90 text-white gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> Apply Leave for {selectedDay}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setSelectedDay(null)} className="border-sidebar-border">
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
