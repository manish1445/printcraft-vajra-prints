"use client";

import React, { useState, useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import Script from "next/script";
import { useRouter } from "next/navigation";
import { useCartStore } from "@/store/useCartStore";
import { useAuthStore } from "@/store/useAuthStore";
import { launchRazorpayPayment } from "@/lib/razorpayClient";
import { CreditCard, ShieldCheck, Lock } from "@/components/ui/icons";

const emptySubscribe = () => () => {};

const CLIENT_RAZORPAY_KEY =
  process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim() || "";
const IS_TEST_MODE_KEY = CLIENT_RAZORPAY_KEY.startsWith("rzp_test_");

export default function CheckoutPage() {
  const router = useRouter();
  const { items, getSubtotal, getTax, getShipping, getTotal, clearCart } =
    useCartStore();
  const { currentUser } = useAuthStore();

  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  const [loading, setLoading] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [paymentCompleted, setPaymentCompleted] = useState(false);
  const [pendingOrderNumber, setPendingOrderNumber] = useState<string | null>(
    null
  );

  // Customer & Shipping state
  const [customerName, setCustomerName] = useState("Karthik Gowda");
  const [customerEmail, setCustomerEmail] = useState("karthik.gowda@gmail.com");
  const [customerPhone, setCustomerPhone] = useState("+91 9945585603");
  const [line1, setLine1] = useState("#50, Obbaya Lane, Cottonpet 2nd Cross");
  const [line2, setLine2] = useState("Near Majestic / City Market");
  const [city, setCity] = useState("Bengaluru");
  const [state, setState] = useState("Karnataka");
  const [postalCode, setPostalCode] = useState("560053");
  const [proofConsent, setProofConsent] = useState(true);
  const [rewardsBalance, setRewardsBalance] = useState(0);
  const [redeemPoints, setRedeemPoints] = useState(0);
  const [appliedPointsDiscount, setAppliedPointsDiscount] = useState(0);

  useEffect(() => {
    const uid = currentUser?.userId || "guest";
    fetch(`/api/shop/account?userId=${encodeURIComponent(uid)}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.success && d.rewards) {
          setRewardsBalance(d.rewards.balance || 0);
        }
      })
      .catch(() => {});
  }, [currentUser?.userId]);

  const handleApplyRewards = async () => {
    const uid = currentUser?.userId || "guest";
    const res = await fetch("/api/shop/account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "validate_redeem_points",
        userId: uid,
        points: redeemPoints,
        subtotal: getSubtotal(),
      }),
    });
    const d = await res.json();
    if (d.success) {
      setAppliedPointsDiscount(d.discountRupees || 0);
    }
  };

  useEffect(() => {
    if (!mounted) return;

    // Authentication takes priority over cart validation. Keeping both checks
    // in one effect prevents an empty guest cart from racing to /cart first.
    if (!currentUser) {
      router.replace(`/login?redirect=${encodeURIComponent("/checkout")}`);
      return;
    }

    if (items.length === 0 && !paymentCompleted) {
      router.replace("/cart");
    }
  }, [mounted, currentUser, items.length, paymentCompleted, router]);

  // Pre-fill from the logged-in customer (keeps demo defaults otherwise)
  useEffect(() => {
    if (currentUser) {
      setCustomerName(currentUser.fullName);
      setCustomerEmail(
        currentUser.email.endsWith("@printcraft.local") ? "" : currentUser.email
      );
      setCustomerPhone(currentUser.phone || "");
      setLine1(currentUser.shippingAddress || "");
      setCity(currentUser.city || "Bengaluru");
      setPostalCode(currentUser.pincode || "");
    }
  }, [currentUser]);

  if (!mounted || !currentUser) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center bg-[#FDFBF7]">
        <div className="w-10 h-10 border-4 border-[#D4AF37] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (items.length === 0 && !paymentCompleted) {
    return null;
  }

  const subtotal = getSubtotal();
  const tax = getTax();
  const shipping = getShipping();
  const total = getTotal();

  const handlePayWithRazorpay = async () => {
    if (loading) return;

    if (!proofConsent) {
      setErrorMessage(
        "Please accept the Prepress Sign-Off Agreement before proceeding to payment."
      );
      return;
    }

    const trimmedPostal = postalCode.trim();
    if (!/^\d{6}$/.test(trimmedPostal)) {
      setErrorMessage("Please enter a valid 6-digit Indian PIN code.");
      return;
    }

    const phoneDigits = customerPhone.replace(/\D/g, "");
    if (phoneDigits.length < 10 || phoneDigits.length > 15) {
      setErrorMessage("Please enter a valid 10-digit phone number.");
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    setStatusNote("Creating order with Razorpay...");

    try {
      const res = await fetch("/api/checkout/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          existingOrderNumber: pendingOrderNumber,
          userId: currentUser?.id,
          customerName: customerName.trim(),
          customerEmail: customerEmail.trim(),
          customerPhone: customerPhone.trim(),
          shippingAddress: {
            line1: line1.trim(),
            line2: line2.trim(),
            city: city.trim(),
            state,
            postalCode: trimmedPostal,
            country: "India",
          },
          items,
          subtotal,
          taxAmount: tax,
          shippingFee: shipping,
          totalAmount: total,
        }),
      });

      const data = (await res.json()) as {
        success?: boolean;
        error?: string;
        orderNumber?: string;
        razorpayOrderId?: string;
        amount?: number;
        currency?: string;
        keyId?: string;
      };

      if (!res.ok || !data.success || !data.orderNumber || !data.razorpayOrderId) {
        throw new Error(data.error || "Failed to initialize order.");
      }

      const orderNumber = data.orderNumber;
      const razorpayOrderId = data.razorpayOrderId;
      setPendingOrderNumber(orderNumber);

      setStatusNote("Opening Razorpay Checkout...");

      await launchRazorpayPayment({
        keyId: data.keyId || CLIENT_RAZORPAY_KEY,
        amount: data.amount ?? Math.round(total * 100),
        currency: data.currency || "INR",
        orderNumber,
        razorpayOrderId,
        customerName,
        customerEmail,
        customerPhone,
        notes: {
          city: city.trim(),
          state,
        },
        mockMode: false,
        onVerifying: () => {
          setStatusNote("Verifying Razorpay payment signature...");
        },
        onSuccess: (verifiedOrderNumber) => {
          setPaymentCompleted(true);
          setStatusNote("Payment verified! Redirecting to order status...");
          clearCart();
          router.push(`/orders/${verifiedOrderNumber}`);
        },
        onError: (msg) => {
          setErrorMessage(msg);
          setStatusNote(null);
          setLoading(false);
        },
        onDismiss: () => {
          setStatusNote(null);
          setErrorMessage(
            `Payment window closed. Order #${orderNumber} is saved — click Pay when ready to complete payment.`
          );
          setLoading(false);
        },
      });
    } catch (err: unknown) {
      console.error("Checkout process error:", err);
      const message =
        err instanceof Error
          ? err.message
          : "Something went wrong during checkout.";
      setErrorMessage(message);
      setStatusNote(null);
      setLoading(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void handlePayWithRazorpay();
  };

  return (
    <div className="min-h-screen py-12 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <Script
        src="https://checkout.razorpay.com/v1/checkout.js"
        strategy="afterInteractive"
      />

      {/* Myntra-style 3-Step Bag Progress Bar */}
      <div className="flex items-center justify-center gap-3 sm:gap-6 text-[11px] font-bold uppercase tracking-widest mb-10 pb-6 border-b border-[#E8E2D5]">
        <Link href="/cart" className="text-emerald-700 hover:underline pb-1">
          1. Bag ✓
        </Link>
        <span className="w-8 sm:w-16 h-px bg-[#D4AF37]" />
        <span className="text-[#12161A] border-b-2 border-[#D4AF37] pb-1">
          2. Address &amp; Review
        </span>
        <span className="w-8 sm:w-16 h-px bg-[#DCD5C5]" />
        <span className="text-[#8C8270] pb-1">3. Payment</span>
      </div>

      <div className="max-w-3xl mb-10">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#12161A]/5 border border-[#12161A]/10 text-xs font-semibold uppercase tracking-wider text-[#12161A] mb-3">
          <ShieldCheck size={14} className="text-[#D4AF37]" />
          <span>India Grounded Prepress Checkout</span>
        </div>
        <h1 className="text-4xl font-serif font-bold text-[#12161A] tracking-tight">
          Shipping & Razorpay Payment
        </h1>
      </div>

      <form
        onSubmit={handleFormSubmit}
        className="grid grid-cols-1 lg:grid-cols-12 gap-10"
      >
        {/* Left Column: Form Details */}
        <div className="lg:col-span-7 space-y-6">
          {/* Customer Contacts */}
          <div className="bg-white p-6 sm:p-8 rounded-2xl border border-[#E8E2D5] shadow-sm space-y-4">
            <h2 className="font-serif font-bold text-lg text-[#12161A] border-b border-[#E8E2D5] pb-2">
              1. Customer & Prepress Contact
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="checkout-name"
                  className="block text-xs font-semibold text-[#12161A] uppercase tracking-wider mb-1"
                >
                  Full Name *
                </label>
                <input
                  id="checkout-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  required
                  minLength={2}
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#DCD5C5] text-xs bg-[#FDFBF7]"
                />
              </div>
              <div>
                <label
                  htmlFor="checkout-phone"
                  className="block text-xs font-semibold text-[#12161A] uppercase tracking-wider mb-1"
                >
                  Phone (for Delivery & Proof WhatsApp) *
                </label>
                <input
                  id="checkout-phone"
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  required
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#DCD5C5] text-xs bg-[#FDFBF7]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="checkout-email"
                className="block text-xs font-semibold text-[#12161A] uppercase tracking-wider mb-1"
              >
                Email Address (Proof PDF will be delivered here) *
              </label>
              <input
                id="checkout-email"
                name="email"
                type="email"
                autoComplete="email"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#DCD5C5] text-xs bg-[#FDFBF7]"
              />
            </div>
          </div>

          {/* Shipping Address */}
          <div className="bg-white p-6 sm:p-8 rounded-2xl border border-[#E8E2D5] shadow-sm space-y-4">
            <h2 className="font-serif font-bold text-lg text-[#12161A] border-b border-[#E8E2D5] pb-2">
              2. Courier Delivery Address (Shiprocket)
            </h2>
            <div>
              <label
                htmlFor="checkout-line1"
                className="block text-xs font-semibold text-[#12161A] uppercase tracking-wider mb-1"
              >
                Street Address / Building Name *
              </label>
              <input
                id="checkout-line1"
                name="address-line1"
                type="text"
                autoComplete="shipping address-line1"
                required
                value={line1}
                onChange={(e) => setLine1(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#DCD5C5] text-xs bg-[#FDFBF7]"
              />
            </div>

            <div>
              <label
                htmlFor="checkout-line2"
                className="block text-xs font-semibold text-[#12161A] uppercase tracking-wider mb-1"
              >
                Landmark / Area (Optional)
              </label>
              <input
                id="checkout-line2"
                name="address-line2"
                type="text"
                autoComplete="shipping address-line2"
                value={line2}
                onChange={(e) => setLine2(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#DCD5C5] text-xs bg-[#FDFBF7]"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="checkout-city"
                  className="block text-xs font-semibold text-[#12161A] uppercase tracking-wider mb-1"
                >
                  City *
                </label>
                <input
                  id="checkout-city"
                  name="city"
                  type="text"
                  autoComplete="shipping address-level2"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#DCD5C5] text-xs bg-[#FDFBF7]"
                />
              </div>

              <div>
                <label
                  htmlFor="checkout-state"
                  className="block text-xs font-semibold text-[#12161A] uppercase tracking-wider mb-1"
                >
                  State *
                </label>
                <select
                  id="checkout-state"
                  name="state"
                  autoComplete="shipping address-level1"
                  value={state}
                  onChange={(e) => setState(e.target.value)}
                  className="w-full px-2.5 py-2.5 rounded-lg border border-[#DCD5C5] text-xs bg-[#FDFBF7]"
                >
                  <option value="Maharashtra">Maharashtra</option>
                  <option value="Karnataka">Karnataka</option>
                  <option value="Delhi">Delhi NCR</option>
                  <option value="Gujarat">Gujarat</option>
                  <option value="Tamil Nadu">Tamil Nadu</option>
                  <option value="Telangana">Telangana</option>
                  <option value="West Bengal">West Bengal</option>
                  <option value="Rajasthan">Rajasthan</option>
                  <option value="Goa">Goa</option>
                  <option value="Punjab">Punjab</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="checkout-pincode"
                  className="block text-xs font-semibold text-[#12161A] uppercase tracking-wider mb-1"
                >
                  PIN Code *
                </label>
                <input
                  id="checkout-pincode"
                  name="postal-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="shipping postal-code"
                  required
                  maxLength={6}
                  pattern="\d{6}"
                  value={postalCode}
                  onChange={(e) =>
                    setPostalCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#DCD5C5] text-xs bg-[#FDFBF7] text-center font-mono"
                />
              </div>
            </div>
          </div>

          {/* 3. Review Order Items (Myntra-style Order Review) */}
          <div className="bg-white p-6 sm:p-8 rounded-2xl border border-[#E8E2D5] shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-[#E8E2D5] pb-2">
              <h2 className="font-serif font-bold text-lg text-[#12161A]">
                3. Review Order Items ({items.length})
              </h2>
              <Link href="/cart" className="text-xs font-semibold text-[#B38F4D] hover:underline">
                Edit Bag
              </Link>
            </div>
            <div className="divide-y divide-[#E8E2D5]">
              {items.map((item) => (
                <div key={item.id} className="py-3 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={item.designSnapshot?.previewUrl || item.productImage}
                      alt={item.productName}
                      className="w-12 h-12 rounded-lg object-cover border border-[#E8E2D5] shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="font-serif font-bold text-sm text-[#12161A] truncate">
                        {item.productName}
                      </p>
                      <p className="text-[11px] text-[#6B6354] truncate">
                        Qty: {item.quantity} •{" "}
                        {Object.entries(item.selectedOptions)
                          .map(([k, v]) => `${k}: ${v}`)
                          .join(", ") || item.category.replace("_", " ")}
                      </p>
                    </div>
                  </div>
                  <span className="font-serif font-bold text-sm text-[#12161A] shrink-0">
                    ₹{item.totalPrice.toLocaleString("en-IN")}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Prepress Proofing Sign-off Acknowledgement */}
          <div className="p-4 rounded-xl bg-amber-50/70 border border-[#D4AF37]/50 space-y-2">
            <label
              htmlFor="checkout-proof-consent"
              className="flex items-start gap-3 cursor-pointer"
            >
              <input
                id="checkout-proof-consent"
                name="proofConsent"
                type="checkbox"
                checked={proofConsent}
                onChange={(e) => setProofConsent(e.target.checked)}
                className="mt-0.5 accent-[#12161A]"
              />
              <span className="text-xs text-[#5A5346] leading-relaxed">
                <strong>Prepress Sign-Off Agreement:</strong> I acknowledge that
                a master high-res proof with trim crop marks will be sent for my
                approval prior to running physical press plates.
              </span>
            </label>
          </div>
        </div>

        {/* Right Column: Order Summary & Razorpay Trigger */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-[#FAF7F0] p-6 sm:p-8 rounded-2xl border border-[#E5DEC9] shadow-md space-y-5">
            <div className="flex items-center justify-between border-b border-[#E8E2D5] pb-3">
              <h2 className="font-serif font-bold text-xl text-[#12161A]">
                Order Breakdown
              </h2>
              {IS_TEST_MODE_KEY && (
                <span className="px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-semibold">
                  Razorpay Test Mode
                </span>
              )}
            </div>

            <div className="space-y-3 text-xs text-[#5A5346]">
              {items.map((it) => (
                <div key={it.id} className="flex justify-between items-start">
                  <div>
                    <span className="font-semibold text-[#12161A] block">
                      {it.quantity}x {it.productName}
                    </span>
                    <span className="text-[10px] text-[#8C8270]">
                      {it.category.replace("_", " ")}
                    </span>
                  </div>
                  <span className="font-mono font-medium text-[#12161A]">
                    ₹{it.totalPrice.toLocaleString("en-IN")}
                  </span>
                </div>
              ))}
            </div>

            <div className="pt-4 border-t border-[#E8E2D5] space-y-2 text-xs text-[#5A5346]">
              <div className="flex justify-between">
                <span>Subtotal:</span>
                <span>₹{subtotal.toLocaleString("en-IN")}</span>
              </div>
              <div className="flex justify-between">
                <span>GST (18%):</span>
                <span>₹{tax.toLocaleString("en-IN")}</span>
              </div>
              <div className="flex justify-between">
                <span>Courier Logistics:</span>
                <span>{shipping === 0 ? "FREE" : `₹${shipping}`}</span>
              </div>
              {appliedPointsDiscount > 0 && (
                <div className="flex justify-between text-emerald-700 font-semibold">
                  <span>Vajra Rewards Redeemed:</span>
                  <span>-₹{appliedPointsDiscount.toLocaleString("en-IN")}</span>
                </div>
              )}
            </div>

            {rewardsBalance > 0 && (
              <div className="p-3 rounded-xl bg-white border border-[#E5DEC9] space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-[#12161A]">
                    Vajra Rewards ({rewardsBalance} pts)
                  </span>
                  <span className="text-[#6B6354]">1 pt = ₹1 (max 25%)</span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={0}
                    max={rewardsBalance}
                    value={redeemPoints}
                    onChange={(e) => setRedeemPoints(Number(e.target.value) || 0)}
                    className="input-atelier text-xs py-1.5 flex-1"
                    placeholder="Points to redeem"
                  />
                  <button
                    type="button"
                    onClick={handleApplyRewards}
                    className="px-3 py-1.5 rounded-lg bg-[#12161A] text-white text-[11px] font-semibold"
                  >
                    Redeem
                  </button>
                </div>
              </div>
            )}

            <div className="pt-3 border-t border-[#E8E2D5] flex items-baseline justify-between">
              <div>
                <span className="text-xs uppercase tracking-wider text-[#8C8270] block">
                  Total Payable (INR)
                </span>
                <span className="text-3xl font-serif font-bold text-[#12161A]">
                  ₹{total.toLocaleString("en-IN")}
                </span>
              </div>
              <span className="text-xs text-emerald-700 font-semibold">
                All Taxes & Logistics Included
              </span>
            </div>

            {/* Status Note */}
            {statusNote && !errorMessage && (
              <div
                role="status"
                aria-live="polite"
                className="p-3 rounded-lg bg-amber-50 border border-[#D4AF37]/40 text-[#5A5346] text-xs flex items-center gap-2"
              >
                <Lock size={14} className="text-[#D4AF37] shrink-0" />
                <span>{statusNote}</span>
              </div>
            )}

            {/* Error Message */}
            {errorMessage && (
              <div
                role="alert"
                aria-live="assertive"
                className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs"
              >
                {errorMessage}
              </div>
            )}

            {/* Razorpay Main CTA */}
            <div className="space-y-2.5 pt-2">
              <button
                type="submit"
                disabled={loading || !proofConsent}
                className="w-full py-4 px-6 bg-[#12161A] text-[#FDFBF7] font-semibold text-xs uppercase tracking-wider rounded-lg hover:bg-neutral-800 transition shadow-lg flex items-center justify-center gap-2 border border-[#D4AF37]/50 disabled:opacity-50"
              >
                <CreditCard size={16} className="text-[#D4AF37]" />
                <span>
                  {loading
                    ? statusNote || "Connecting to Razorpay..."
                    : `Pay ₹${total.toLocaleString("en-IN")} via Razorpay`}
                </span>
              </button>
            </div>

            {/* Indian Payment Badges */}
            <div className="pt-4 border-t border-[#E8E2D5] text-center space-y-2">
              <span className="text-[10px] text-[#8C8270] uppercase tracking-wider font-semibold block">
                Supported Indian Payment Channels:
              </span>
              <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-[#5A5346] font-medium">
                <span className="px-2 py-0.5 rounded bg-white border border-[#E8E2D5]">
                  UPI (GPay / PhonePe / Paytm)
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-[#E8E2D5]">
                  Debit & Credit Cards
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-[#E8E2D5]">
                  Netbanking (50+ Banks)
                </span>
              </div>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
