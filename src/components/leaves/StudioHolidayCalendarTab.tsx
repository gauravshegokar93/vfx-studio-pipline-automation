"use client";

import React, { useMemo, useState } from 'react';
import {
  Calendar as CalendarIcon,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Clock,
  LayoutGrid,
  Sparkles,
  Sun,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { StudioHoliday, WeeklyOffOccurrence } from '@/lib/types';

interface StudioHolidayCalendarTabProps {
  year: number;
  month: number;
  onChangeYear: (year: number) => void;
  onChangeMonth: (month: number, year: number) => void;
  publishedHolidays: StudioHoliday[];
  weeklyOffDays: number[];
  nextWeeklyOff?: WeeklyOffOccurrence | null;
  loading: boolean;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_MINI = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function toYmd(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function StudioHolidayCalendarTab({
  year,
  month,
  onChangeYear,
  onChangeMonth,
  publishedHolidays,
  weeklyOffDays,
  nextWeeklyOff,
  loading,
}: StudioHolidayCalendarTabProps) {
  const [viewMode, setViewMode] = useState<'year' | 'month'>('year');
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

  const officialHolidaysOnly = useMemo(
    () => publishedHolidays.filter((h) => h.status === 'Published'),
    [publishedHolidays]
  );

  const holidayMapByDate = useMemo(() => {
    const map = new Map<string, StudioHoliday[]>();
    for (const h of officialHolidaysOnly) {
      const sMs = new Date(`${h.startDate}T00:00:00Z`).getTime();
      const eMs = new Date(`${h.endDate}T00:00:00Z`).getTime();
      if (Number.isNaN(sMs) || Number.isNaN(eMs)) continue;
      for (let ms = sMs; ms <= eMs; ms += 86400000) {
        const ymd = new Date(ms).toISOString().slice(0, 10);
        if (!map.has(ymd)) map.set(ymd, []);
        map.get(ymd)!.push(h);
      }
    }
    return map;
  }, [officialHolidaysOnly]);

  const upcomingOfficial = useMemo(
    () =>
      officialHolidaysOnly
        .filter((h) => h.endDate >= todayYmd)
        .sort((a, b) => a.startDate.localeCompare(b.startDate)),
    [officialHolidaysOnly, todayYmd]
  );

  const pastOfficial = useMemo(
    () =>
      officialHolidaysOnly
        .filter((h) => h.endDate < todayYmd)
        .sort((a, b) => b.startDate.localeCompare(a.startDate)),
    [officialHolidaysOnly, todayYmd]
  );

  const weeklyOffNamesText = useMemo(() => {
    const names = Array.from(weeklyOffSet).sort().map((d) => DAY_NAMES[d]);
    return names.length > 0 ? names.join(', ') : 'Sunday';
  }, [weeklyOffSet]);

  const selectedDayInfo = useMemo(() => {
    if (!selectedDay) return null;
    const dow = new Date(`${selectedDay}T00:00:00Z`).getUTCDay();
    return {
      ymd: selectedDay,
      dayName: DAY_NAMES[dow],
      isWeeklyOff: weeklyOffSet.has(dow),
      holidays: holidayMapByDate.get(selectedDay) || [],
    };
  }, [selectedDay, weeklyOffSet, holidayMapByDate]);

  const buildMonthCells = (y: number, m: number) => {
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const firstUtcDay = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const leadingEmpty = (firstUtcDay + 6) % 7;
    const list: Array<{ day: number | null; ymd: string | null; isWeeklyOff: boolean }> = [];
    for (let i = 0; i < leadingEmpty; i++) {
      list.push({ day: null, ymd: null, isWeeklyOff: false });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = toYmd(y, m, d);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      list.push({ day: d, ymd, isWeeklyOff: weeklyOffSet.has(dow) });
    }
    while (list.length % 7 !== 0) {
      list.push({ day: null, ymd: null, isWeeklyOff: false });
    }
    return list;
  };

  const monthCells = useMemo(() => buildMonthCells(year, month), [year, month, weeklyOffSet]);

  return (
    <div className="space-y-4">
      {/* Top Policy & Controls Card */}
      <Card className="bg-card border border-sidebar-border p-4 md:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-sky-400" /> Official Studio Holiday Calendar — {year}
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Central HR-published studio holidays &amp; automatic {weeklyOffNamesText} Weekly Off schedule. Individual employee leaves are shown separately in My Leave Calendar.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-sidebar-border bg-black/40 p-0.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setViewMode('year')}
                className={cn(
                  'h-7 px-2.5 text-xs gap-1',
                  viewMode === 'year' ? 'bg-sky-600 text-white hover:bg-sky-600' : 'text-zinc-300'
                )}
              >
                <LayoutGrid className="w-3.5 h-3.5" /> Full Year ({year})
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setViewMode('month')}
                className={cn(
                  'h-7 px-2.5 text-xs gap-1',
                  viewMode === 'month' ? 'bg-sky-600 text-white hover:bg-sky-600' : 'text-zinc-300'
                )}
              >
                <CalendarRange className="w-3.5 h-3.5" /> Month View
              </Button>
            </div>

            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  viewMode === 'year'
                    ? onChangeYear(year - 1)
                    : onChangeMonth(month === 1 ? 12 : month - 1, month === 1 ? year - 1 : year)
                }
                className="border-sidebar-border h-8 px-2"
              >
                <ChevronLeft className="w-4 h-4" />
              </Button>
              <span className="text-xs font-mono font-bold text-white px-2">
                {viewMode === 'year' ? year : `${SHORT_MONTHS[month - 1]} ${year}`}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  viewMode === 'year'
                    ? onChangeYear(year + 1)
                    : onChangeMonth(month === 12 ? 1 : month + 1, month === 12 ? year + 1 : year)
                }
                className="border-sidebar-border h-8 px-2"
              >
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </div>

        {/* Legend */}
        <div className="flex flex-wrap items-center gap-2 text-[11px] bg-black/25 border border-sidebar-border/70 rounded-lg px-3 py-2">
          <span className="text-muted-foreground font-semibold mr-1">Studio Calendar Legend:</span>
          <Badge variant="outline" className="bg-violet-500/20 text-violet-200 border-violet-500/40 text-[10px] gap-1">
            <Sun className="w-2.5 h-2.5" /> {weeklyOffNamesText} – Weekly Off (Auto)
          </Badge>
          <Badge variant="outline" className="bg-sky-500/25 text-sky-100 border-sky-400/50 text-[10px]">
            HR Studio Holiday (Full Day)
          </Badge>
          <Badge variant="outline" className="bg-cyan-500/20 text-cyan-200 border-cyan-500/40 text-[10px]">
            HR Studio Holiday (1st / 2nd Half)
          </Badge>
          {nextWeeklyOff && (
            <span className="ml-auto text-violet-200 font-medium hidden md:inline">
              Next Weekly Off: {nextWeeklyOff.date} ({nextWeeklyOff.label})
            </span>
          )}
        </div>

        {loading ? (
          <div className="h-64 flex items-center justify-center text-sm text-muted-foreground">
            Loading official studio holiday schedule...
          </div>
        ) : viewMode === 'year' ? (
          /* 12-Month Full Year Calendar Grid */
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {MONTH_NAMES.map((mName, idx) => {
              const mNum = idx + 1;
              const cells = buildMonthCells(year, mNum);
              return (
                <div key={mName} className="rounded-lg border border-sidebar-border bg-black/25 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between px-1">
                    <button
                      type="button"
                      onClick={() => {
                        onChangeMonth(mNum, year);
                        setViewMode('month');
                      }}
                      className="text-xs font-bold text-white hover:text-sky-300 transition-colors"
                    >
                      {mName} {year}
                    </button>
                    <span className="text-[10px] text-muted-foreground font-mono">
                      {officialHolidaysOnly.filter((h) => h.startDate.slice(0, 7) === `${year}-${String(mNum).padStart(2, '0')}`).length || 0} hol
                    </span>
                  </div>

                  <div className="grid grid-cols-7 gap-0.5 text-center">
                    {WEEKDAY_MINI.map((w, i) => (
                      <div key={i} className={cn('text-[9px] font-bold py-0.5', i === 6 ? 'text-violet-300' : 'text-zinc-500')}>
                        {w}
                      </div>
                    ))}
                    {cells.map((c, ci) => {
                      if (!c.day || !c.ymd) return <div key={`e-${ci}`} className="h-6" />;
                      const dayHols = holidayMapByDate.get(c.ymd) || [];
                      const isToday = c.ymd === todayYmd;
                      const isHalf = dayHols.some((h) => h.dayPortion !== 'FULL_DAY');
                      return (
                        <button
                          key={c.ymd}
                          type="button"
                          onClick={() => setSelectedDay(c.ymd)}
                          title={
                            dayHols.length > 0
                              ? `${dayHols.map((h) => `${h.name} (${h.dayPortionLabel})`).join(', ')}`
                              : c.isWeeklyOff
                                ? `${c.ymd}: Weekly Off`
                                : c.ymd
                          }
                          className={cn(
                            'h-6 w-full rounded text-[10px] font-mono flex items-center justify-center transition-colors',
                            dayHols.length > 0
                              ? isHalf
                                ? 'bg-cyan-500/30 text-cyan-100 border border-cyan-400/50 font-bold'
                                : 'bg-sky-500/35 text-sky-100 border border-sky-400/60 font-bold'
                              : c.isWeeklyOff
                                ? 'bg-violet-500/15 text-violet-300 border border-violet-500/25'
                                : 'text-zinc-300 hover:bg-white/5',
                            isToday && 'ring-1 ring-crimson'
                          )}
                        >
                          {c.day}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* Single Month Detailed Holiday View */
          <div className="overflow-x-auto">
            <div className="min-w-[700px]">
              <div className="grid grid-cols-7 gap-1.5 mb-1.5">
                {WEEKDAY_HEADERS.map((wd) => (
                  <div
                    key={wd}
                    className={cn(
                      'text-center text-[11px] font-bold uppercase tracking-wider py-1.5 rounded bg-black/30 border border-sidebar-border/60',
                      wd === 'Sun' ? 'text-violet-300' : 'text-zinc-300'
                    )}
                  >
                    {wd}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1.5">
                {monthCells.map((cell, idx) => {
                  if (!cell.day || !cell.ymd) {
                    return <div key={`mempty-${idx}`} className="min-h-[92px] rounded-md bg-black/15 border border-sidebar-border/30" />;
                  }
                  const dayHols = holidayMapByDate.get(cell.ymd) || [];
                  const isToday = cell.ymd === todayYmd;
                  return (
                    <button
                      key={cell.ymd}
                      type="button"
                      onClick={() => setSelectedDay(cell.ymd)}
                      className={cn(
                        'min-h-[92px] rounded-md border p-1.5 text-left transition-colors flex flex-col justify-start gap-1 hover:border-sky-400/60',
                        dayHols.length > 0
                          ? 'bg-sky-950/35 border-sky-500/45'
                          : cell.isWeeklyOff
                            ? 'bg-violet-950/25 border-violet-500/30'
                            : 'bg-black/30 border-sidebar-border/80',
                        isToday && 'ring-1 ring-crimson border-crimson/70'
                      )}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span className={cn('text-xs font-bold font-mono px-1.5 py-0.5 rounded', isToday ? 'bg-crimson text-white' : 'text-zinc-200')}>
                          {cell.day}
                        </span>
                        {cell.isWeeklyOff && (
                          <span className="text-[9px] font-semibold text-violet-300 uppercase">Off</span>
                        )}
                      </div>
                      {cell.isWeeklyOff && dayHols.length === 0 && (
                        <div className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-200 truncate">
                          Weekly Off
                        </div>
                      )}
                      {dayHols.map((h) => (
                        <div
                          key={h.id}
                          className={cn(
                            'text-[10px] px-1.5 py-0.5 rounded border truncate',
                            h.dayPortion === 'FULL_DAY'
                              ? 'bg-sky-500/25 border-sky-400/50 text-sky-100'
                              : 'bg-cyan-500/25 border-cyan-400/50 text-cyan-100'
                          )}
                          title={`${h.name} (${h.dayPortionLabel})`}
                        >
                          {h.name}
                        </div>
                      ))}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* Upcoming & Past Official Studio Holidays Tables (No personal employee leaves mixed here) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="bg-card border border-sidebar-border p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold text-white flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-sky-400" /> Upcoming Official Studio Holidays
            </h4>
            <Badge variant="outline" className="text-[10px] border-sky-500/40 text-sky-200">
              {upcomingOfficial.length} Published
            </Badge>
          </div>

          {nextWeeklyOff && (
            <div className="rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-2 flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 text-violet-100 font-medium">
                <Sun className="w-4 h-4 text-violet-300 shrink-0" />
                {nextWeeklyOff.label} (Automatic Weekly Off)
              </span>
              <span className="font-mono text-violet-200">{nextWeeklyOff.date}</span>
            </div>
          )}

          {upcomingOfficial.length === 0 ? (
            <p className="text-xs text-muted-foreground py-6 text-center border border-dashed border-sidebar-border rounded-lg">
              No additional HR-published upcoming holidays scheduled. Only configured Weekly Off applies.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="border-sidebar-border hover:bg-transparent">
                    <TableHead className="text-xs">Date</TableHead>
                    <TableHead className="text-xs">Holiday</TableHead>
                    <TableHead className="text-xs">Type &amp; Duration</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {upcomingOfficial.map((h) => (
                    <TableRow key={h.id} className="border-sidebar-border/70">
                      <TableCell className="font-mono text-xs text-zinc-200 whitespace-nowrap">
                        {h.startDate === h.endDate ? h.startDate : `${h.startDate} → ${h.endDate}`}
                      </TableCell>
                      <TableCell>
                        <div className="text-xs font-semibold text-white">{h.name}</div>
                        {h.description && <div className="text-[11px] text-muted-foreground">{h.description}</div>}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          <Badge variant="outline" className="text-[10px] border-sky-500/40 text-sky-200">
                            {h.holidayType || 'Studio Holiday'}
                          </Badge>
                          <Badge variant="outline" className="text-[10px] border-cyan-500/40 text-cyan-200">
                            {h.dayPortionLabel} ({Number(h.holidayDays).toFixed(1)}d)
                          </Badge>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>

        <Card className="bg-card border border-sidebar-border p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-zinc-400" /> Past Studio Holidays ({year})
            </h4>
            <Badge variant="outline" className="text-[10px] border-sidebar-border text-zinc-300">
              {pastOfficial.length} Past
            </Badge>
          </div>

          {pastOfficial.length === 0 ? (
            <p className="text-xs text-muted-foreground py-8 text-center border border-dashed border-sidebar-border rounded-lg">
              No past published studio holidays recorded for this period.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="border-sidebar-border hover:bg-transparent">
                    <TableHead className="text-xs">Date</TableHead>
                    <TableHead className="text-xs">Holiday</TableHead>
                    <TableHead className="text-xs">Duration</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pastOfficial.map((h) => (
                    <TableRow key={h.id} className="border-sidebar-border/70">
                      <TableCell className="font-mono text-xs text-zinc-300 whitespace-nowrap">
                        {h.startDate === h.endDate ? h.startDate : `${h.startDate} → ${h.endDate}`}
                      </TableCell>
                      <TableCell>
                        <div className="text-xs font-medium text-zinc-200">{h.name}</div>
                        <div className="text-[11px] text-muted-foreground">{h.holidayType || 'Studio Holiday'}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px] border-sidebar-border text-zinc-300">
                          {h.dayPortionLabel} ({Number(h.holidayDays).toFixed(1)}d)
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>
      </div>

      {/* Selected Date Details Modal (Read-Only Studio Schedule) */}
      <Dialog open={Boolean(selectedDayInfo)} onOpenChange={(o) => !o && setSelectedDay(null)}>
        <DialogContent className="bg-card border-sidebar-border text-white max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-sky-400" />
              {selectedDayInfo?.ymd} ({selectedDayInfo?.dayName})
            </DialogTitle>
            <DialogDescription>Official studio calendar status for this date.</DialogDescription>
          </DialogHeader>

          <div className="space-y-2.5">
            {selectedDayInfo?.isWeeklyOff && (
              <div className="rounded-lg border border-violet-500/40 bg-violet-500/10 p-3 flex items-center gap-2 text-xs text-violet-100">
                <Sun className="w-4 h-4 text-violet-300 shrink-0" />
                <span>
                  <strong>{selectedDayInfo.dayName} – Weekly Off:</strong> Regular studio non-working day excluded from working &amp; leave calculations.
                </span>
              </div>
            )}

            {selectedDayInfo && selectedDayInfo.holidays.length > 0 ? (
              selectedDayInfo.holidays.map((h) => (
                <div key={h.id} className="rounded-lg border border-sky-500/40 bg-sky-500/10 p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-sky-100">{h.name}</span>
                    <Badge variant="outline" className="text-[10px] border-sky-400/50 text-sky-200">
                      {h.dayPortionLabel}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-sky-300">{h.holidayType || 'Studio Holiday'}</div>
                  {h.description && <p className="text-xs text-sky-100/80">{h.description}</p>}
                </div>
              ))
            ) : !selectedDayInfo?.isWeeklyOff ? (
              <p className="text-xs text-muted-foreground bg-black/25 rounded p-3 border border-sidebar-border">
                Regular Studio Working Day (no official holiday scheduled).
              </p>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
