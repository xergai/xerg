// Server-side events, sent without the SDK.
export async function capture(event: string, distinctId: string) {
  await fetch("https://us.i.posthog.com/capture/", {
    method: "POST",
    body: JSON.stringify({ api_key: process.env.NEXT_PUBLIC_POSTHOG_KEY, event, distinct_id: distinctId }),
  });
}
