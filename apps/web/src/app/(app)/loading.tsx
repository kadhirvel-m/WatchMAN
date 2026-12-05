import { LoadingRegion, Skeleton } from '@/components/ds/states';

export default function Loading() {
  return (
    <LoadingRegion className="grid gap-4">
      <Skeleton className="h-7 w-56" />
      <Skeleton className="h-4 w-80 max-w-full" />
      <div className="mt-2 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-28 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-72 rounded-xl" />
    </LoadingRegion>
  );
}
