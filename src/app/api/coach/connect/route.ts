import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthRequiredError, requireAuth } from "@/lib/auth-guard";
import {
  beginSignIn,
  bindingName,
  disconnect,
  finishSignIn,
  localOrigin,
  selectAccount,
} from "@/lib/coach-auth";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
export async function POST(request: NextRequest) {
  try {
    await requireAuth();
    if (!request.headers.get("content-type")?.startsWith("application/json"))
      return new NextResponse(null, { status: 415 });
    const input = z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("connect"), id: z.uuid().optional() }),
        z.object({ action: z.literal("disconnect"), id: z.uuid() }),
        z.object({ action: z.literal("select"), id: z.uuid() }),
      ])
      .parse(await request.json());
    if (input.action === "disconnect")
      return NextResponse.json({ revoked: await disconnect(input.id) }, { headers });
    if (input.action === "select") {
      await selectAccount(input.id);
      return NextResponse.json({ selected: true }, { headers });
    }
    const origin = request.headers.get("origin");
    if (!origin || !localOrigin(origin, request.headers.get("host"))) {
      return NextResponse.json({ error: "Open BJJ Notes on localhost to connect ChatGPT." }, { status: 400 });
    }
    const { url, binding } = await beginSignIn(origin, input.id);
    const response = NextResponse.json({ url }, { headers });
    response.cookies.set(bindingName, binding, {
      httpOnly: true,
      sameSite: "lax",
      path: "/api/coach/connect",
      maxAge: 600,
    });
    return response;
  } catch (error) {
    return NextResponse.json(
      { error: "Could not change your connection. Try again." },
      { status: error instanceof AuthRequiredError ? 401 : 400 },
    );
  }
}

export async function GET(request: NextRequest) {
  try {
    await requireAuth();
    const { origin, status } = await finishSignIn(
      request.nextUrl.searchParams.get("state") ?? "",
      request.cookies.get(bindingName)?.value ?? "",
      request.headers.get("host") ?? "",
    );
    const response = NextResponse.redirect(origin + "/train?tab=coach&connection=" + status, {
      status: 303,
      headers,
    });
    if (status !== "failed")
      response.cookies.set("bjj-coach-mode", "plan", { path: "/", sameSite: "lax", maxAge: 31536000 });
    response.cookies.set(bindingName, "", { maxAge: 0, path: "/api/coach/connect" });
    return response;
  } catch {
    return new NextResponse("Sign-in expired. Return to Training and try again.", { status: 400, headers });
  }
}
