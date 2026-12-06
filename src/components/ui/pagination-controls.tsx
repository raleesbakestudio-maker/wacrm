'use client';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

interface PaginationControlsProps {
  page: number;
  pageSize: number;
  totalCount: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextSize: number) => void;
  pageSizeOptions?: number[];
}

export function PaginationControls({
  page,
  pageSize,
  totalCount,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [25, 50, 100],
}: PaginationControlsProps) {
  if (totalCount <= 0) return null;

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const hasPrev = page > 0;
  const hasNext = page < totalPages - 1;
  const start = page * pageSize + 1;
  const end = Math.min((page + 1) * pageSize, totalCount);

  return (
    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between pt-2">
      <div className="flex items-center justify-between sm:justify-start gap-3">
        <p className="text-xs text-slate-400 font-medium">
          Showing <span className="font-semibold text-white">{start.toLocaleString()}</span>-
          <span className="font-semibold text-white">{end.toLocaleString()}</span> of{' '}
          <span className="font-semibold text-white">{totalCount.toLocaleString()}</span>
        </p>

        {onPageSizeChange && (
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center gap-1 text-[11px] text-slate-300 hover:text-white border border-slate-700 rounded-lg px-2 py-0.5 bg-slate-900">
              <span>{pageSize} / page</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="bg-slate-900 border-slate-700 w-24 shadow-lg"
            >
              {pageSizeOptions.map((sz) => (
                <DropdownMenuItem
                  key={sz}
                  onClick={() => {
                    onPageSizeChange(sz);
                    onPageChange(0);
                  }}
                  className={cn('text-xs', pageSize === sz && 'text-primary font-semibold')}
                >
                  {sz} rows
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between sm:justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!hasPrev}
            onClick={() => onPageChange(Math.max(0, page - 1))}
            className="border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 text-xs h-8 px-2.5 rounded-xl disabled:opacity-30"
          >
            <ChevronLeft className="size-3.5 mr-1" />
            Prev
          </Button>
          <span className="text-xs text-slate-400 px-2 font-mono font-medium">
            {page + 1} / {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={!hasNext}
            onClick={() => onPageChange(page + 1)}
            className="border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 text-xs h-8 px-2.5 rounded-xl disabled:opacity-30"
          >
            Next
            <ChevronRight className="size-3.5 ml-1" />
          </Button>
        </div>
      )}
    </div>
  );
}
