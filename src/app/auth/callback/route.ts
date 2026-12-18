import { NextResponse } from "next/server";
import { receiveCode } from "@/lib/coach-auth";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  try {
    const location = await receiveCode(new URL(request.url).searchParams, request.headers.get("host") ?? "");
    return NextResponse.redirect(location, { status: 303, headers });
  } catch {
    return new NextResponse("This sign-in link expired or is invalid. Start again from Training.", {
      status: 400,
      headers,
    });
  }
}
