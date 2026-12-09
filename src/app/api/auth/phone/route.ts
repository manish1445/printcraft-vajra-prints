import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { normalizePhoneE164 } from "@/lib/phone";

const phoneOtpSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send"), phone: z.string().trim().min(1).max(40) }),
  z.object({
    action: z.literal("verify"),
    phone: z.string().trim().min(1).max(40),
    token: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code."),
  }),
]);

function createSupabaseAuthClient() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;

  if (!url || !key) return null;

  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const parsed = phoneOtpSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid phone verification request." },
      { status: 400 }
    );
  }

  const phone = normalizePhoneE164(parsed.data.phone);
  if (!phone) {
    return NextResponse.json(
      { error: "Enter a valid mobile number with country code, such as +91 98765 43210." },
      { status: 400 }
    );
  }

  const supabase = createSupabaseAuthClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Phone verification is not configured for this deployment." },
      { status: 503 }
    );
  }

  if (parsed.data.action === "send") {
    const { error } = await supabase.auth.signInWithOtp({
      phone,
      options: { shouldCreateUser: true },
    });

    if (error) {
      return NextResponse.json(
        { error: "Could not send a code. Check the phone number and SMS provider setup." },
        { status: 400 }
      );
    }

    return NextResponse.json({ success: true });
  }

  const { error } = await supabase.auth.verifyOtp({
    phone,
    token: parsed.data.token,
    type: "sms",
  });

  if (error) {
    return NextResponse.json({ error: "That code is invalid or expired." }, { status: 400 });
  }

  return NextResponse.json({ success: true });
}
