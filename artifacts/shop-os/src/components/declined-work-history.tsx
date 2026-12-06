import { useGetDeclinedWorkRecommendationHistory } from "@workspace/api-client-react";

export function DeclinedWorkHistoryPanel({ id }: { id: number }) {
  const { data, isLoading, error } = useGetDeclinedWorkRecommendationHistory(id);
  if (isLoading) return <p className="text-xs text-muted-foreground mt-2">Loading history…</p>;
  if (error) return <p className="text-xs text-destructive mt-2">Could not load the audit history.</p>;
  if (!data?.data.length) return <p className="text-xs text-muted-foreground mt-2">No history has been recorded yet.</p>;
  return (
    <ol className="mt-2 space-y-2 border-l pl-4">
      {data.data.map(event => (
        <li key={event.id} className="text-xs">
          <span className="font-medium capitalize">{event.eventType.replaceAll("_", " ")}</span>
          <span className="text-muted-foreground"> · {new Date(event.occurredAt).toLocaleString()}</span>
          {Object.entries(event.payload).length > 0 && (
            <pre className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{JSON.stringify(event.payload, null, 2)}</pre>
          )}
        </li>
      ))}
    </ol>
  );
}
