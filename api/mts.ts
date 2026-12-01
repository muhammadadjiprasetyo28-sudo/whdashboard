export const config = {
  runtime: 'edge',
};

export default async function handler(_req: Request) {
  // Use hl=id to force Indonesian locale (DD/MM/YYYY) consistently regardless of Vercel/Local server location
  const baseCsvUrl =
    'https://docs.google.com/spreadsheets/d/e/2PACX-1vSbvA_5FOxi2-nkfz8iJbptOhDfBCLM5LnTwrVLeJ4pf1hlGjSBywsTXQYYtEjuo0DY2M63wcJmc0tP/pub?gid=263347272&single=true&output=csv&hl=id';
  const csvUrl = `${baseCsvUrl}&_t=${Date.now()}`;

  try {
    const response = await fetch(csvUrl, {
      cache: 'no-store',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36',
        Accept: 'text/csv,application/csv,text/plain,*/*',
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
        'Cache-Control': 'no-cache, no-store',
      },
    });

    if (!response.ok) {
      return new Response(
        `Failed to fetch from Google Sheets: ${response.status} ${response.statusText}`,
        { status: response.status }
      );
    }

    const text = await response.text();
    return new Response(text, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    });
  } catch (err: any) {
    return new Response(`Error: ${err.message}`, { status: 500 });
  }
}
