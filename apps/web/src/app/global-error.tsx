'use client';

/** Last-resort boundary (renders without providers, so copy is bilingual and inline). */
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', display: 'grid', placeItems: 'center', minHeight: '100vh', margin: 0 }}>
        <div role="alert" style={{ textAlign: 'center', padding: 24 }}>
          <h1 style={{ fontSize: 20 }}>Something went wrong · ஏதோ தவறு நடந்தது</h1>
          <button type="button" onClick={reset} style={{ marginTop: 12, padding: '8px 16px' }}>
            Try again · மீண்டும் முயற்சிக்கவும்
          </button>
        </div>
      </body>
    </html>
  );
}
