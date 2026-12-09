import { NextResponse } from "next/server";
import { createRazorpayOrder, getPublicRazorpayKeyId } from "@/lib/razorpay";
import { getOrderByNumber, saveOrder, updateOrderStatus } from "@/lib/orderStore";
import { OrderRecord } from "@/lib/mockData";

interface CheckoutItemPayload {
  productId?: unknown;
  productName?: unknown;
  quantity?: unknown;
  unitPrice?: unknown;
  totalPrice?: unknown;
  selectedOptions?: unknown;
  designSnapshot?: {
    title?: unknown;
  };
  laserSpecs?: {
    cutLengthMm?: unknown;
    areaCm2?: unknown;
    material?: unknown;
  };
}

interface ShippingAddressPayload {
  line1?: unknown;
  line2?: unknown;
  city?: unknown;
  state?: unknown;
  postalCode?: unknown;
  country?: unknown;
}

interface CreateOrderBody {
  orderNumber?: unknown;
  existingOrderNumber?: unknown;
  userId?: unknown;
  customerName?: unknown;
  customerEmail?: unknown;
  customerPhone?: unknown;
  shippingAddress?: ShippingAddressPayload;
  items?: unknown;
}

async function generateUniqueOrderNumber(): Promise<string> {
  const year = new Date().getFullYear();
  for (let attempt = 0; attempt < 20; attempt++) {
    const suffix = Math.floor(1000 + Math.random() * 9000);
    const candidate = `VP-${year}-${suffix}`;
    if (!(await getOrderByNumber(candidate))) {
      return candidate;
    }
  }
  return `VP-${year}-${Date.now().toString().slice(-6)}`;
}

function sanitizeStringRecord(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      result[k] = String(v);
    }
  }
  return result;
}

export async function POST(req: Request) {
  try {
    let body: CreateOrderBody;
    try {
      body = (await req.json()) as CreateOrderBody;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request payload." },
        { status: 400 }
      );
    }

    const userId =
      typeof body.userId === "string" && body.userId.trim()
        ? body.userId.trim()
        : undefined;

    // Retry payment for an existing unpaid order (e.g. from /orders/[orderNumber])
    const retryOrderNum =
      typeof body.orderNumber === "string" ? body.orderNumber.trim() : "";
    if (retryOrderNum && !body.items) {
      const existing = await getOrderByNumber(retryOrderNum);
      if (!existing) {
        return NextResponse.json({ error: "Order not found." }, { status: 404 });
      }
      if (existing.paymentStatus === "CAPTURED" || existing.status !== "PLACED") {
        return NextResponse.json(
          { error: "Payment has already been completed for this order." },
          { status: 400 }
        );
      }

      const razorpayOrder = await createRazorpayOrder({
        amountInRupees: existing.totalAmount,
        orderNumber: existing.orderNumber,
        customerEmail: existing.customerEmail,
        customerPhone: existing.customerPhone,
        notes: {
          customerName: existing.customerName,
          itemCount: String(existing.items.length),
          retry: "true",
        },
      });

      await updateOrderStatus(existing.orderNumber, {
        razorpayOrderId: razorpayOrder.id,
        paymentStatus: "PENDING",
        paymentError: undefined,
      });

      return NextResponse.json({
        success: true,
        orderNumber: existing.orderNumber,
        razorpayOrderId: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
        keyId: getPublicRazorpayKeyId(),
        mockMode: razorpayOrder.mockMode,
      });
    }

    if (!userId) {
      return NextResponse.json(
        { error: "Please sign in before placing an order." },
        { status: 401 }
      );
    }

    const customerName =
      typeof body.customerName === "string" ? body.customerName.trim() : "";
    const customerEmail =
      typeof body.customerEmail === "string" ? body.customerEmail.trim() : "";
    const customerPhone =
      typeof body.customerPhone === "string" ? body.customerPhone.trim() : "";

    if (customerName.length < 2) {
      return NextResponse.json(
        { error: "Please enter a valid full name." },
        { status: 400 }
      );
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      return NextResponse.json(
        { error: "Please enter a valid email address." },
        { status: 400 }
      );
    }

    const phoneDigits = customerPhone.replace(/\D/g, "");
    if (phoneDigits.length < 10 || phoneDigits.length > 15) {
      return NextResponse.json(
        { error: "Please enter a valid 10-digit Indian phone number." },
        { status: 400 }
      );
    }

    const addr = body.shippingAddress;
    const line1 = typeof addr?.line1 === "string" ? addr.line1.trim() : "";
    const line2 = typeof addr?.line2 === "string" ? addr.line2.trim() : "";
    const city = typeof addr?.city === "string" ? addr.city.trim() : "";
    const state = typeof addr?.state === "string" ? addr.state.trim() : "";
    const postalCode =
      typeof addr?.postalCode === "string" ? addr.postalCode.trim() : "";
    const country =
      typeof addr?.country === "string" && addr.country.trim()
        ? addr.country.trim()
        : "India";

    if (!line1 || !city || !state || !/^\d{6}$/.test(postalCode)) {
      return NextResponse.json(
        { error: "Please provide a complete delivery address with a 6-digit PIN code." },
        { status: 400 }
      );
    }

    if (!Array.isArray(body.items) || body.items.length === 0) {
      return NextResponse.json(
        { error: "Your cart is empty. Add at least one print item before checkout." },
        { status: 400 }
      );
    }

    const normalizedItems: OrderRecord["items"] = [];
    for (const rawItem of body.items as CheckoutItemPayload[]) {
      const productId =
        typeof rawItem?.productId === "string" ? rawItem.productId.trim() : "";
      const productName =
        typeof rawItem?.productName === "string" ? rawItem.productName.trim() : "";
      const quantity = Number(rawItem?.quantity);
      const unitPrice = Number(rawItem?.unitPrice);
      const totalPrice = Number(rawItem?.totalPrice);

      if (
        !productId ||
        !productName ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        !Number.isFinite(unitPrice) ||
        unitPrice <= 0 ||
        !Number.isFinite(totalPrice) ||
        totalPrice <= 0
      ) {
        return NextResponse.json(
          { error: "One or more cart items have invalid quantity or pricing." },
          { status: 400 }
        );
      }

      const expectedLineTotal = Math.round(unitPrice * quantity * 100) / 100;
      if (Math.abs(totalPrice - expectedLineTotal) > 1.5) {
        return NextResponse.json(
          { error: `Invalid line total for "${productName}".` },
          { status: 400 }
        );
      }

      const normalizedLineTotal = Math.round(totalPrice * 100) / 100;

      const laserSpecs =
        rawItem.laserSpecs &&
        Number.isFinite(Number(rawItem.laserSpecs.cutLengthMm)) &&
        Number.isFinite(Number(rawItem.laserSpecs.areaCm2)) &&
        typeof rawItem.laserSpecs.material === "string"
          ? {
              cutLengthMm: Number(rawItem.laserSpecs.cutLengthMm),
              areaCm2: Number(rawItem.laserSpecs.areaCm2),
              material: rawItem.laserSpecs.material,
            }
          : undefined;

      normalizedItems.push({
        productId,
        productName,
        quantity,
        unitPrice: Math.round(unitPrice * 100) / 100,
        totalPrice: normalizedLineTotal,
        selectedOptions: sanitizeStringRecord(rawItem.selectedOptions),
        designId:
          typeof rawItem.designSnapshot?.title === "string"
            ? rawItem.designSnapshot.title
            : undefined,
        laserSpecs,
      });
    }

    const subtotal =
      Math.round(
        normalizedItems.reduce((sum, item) => sum + item.totalPrice, 0) * 100
      ) / 100;
    const taxAmount = Math.round(subtotal * 0.18);
    const shippingFee = subtotal === 0 ? 0 : subtotal >= 2000 ? 0 : 120;
    const totalAmount = Math.round((subtotal + taxAmount + shippingFee) * 100) / 100;

    if (totalAmount < 1) {
      return NextResponse.json(
        { error: "Order total must be at least ₹1." },
        { status: 400 }
      );
    }

    // Reuse existing unpaid PLACED order when retrying from checkout to prevent duplicate orders
    const existingOrderNumber =
      typeof body.existingOrderNumber === "string"
        ? body.existingOrderNumber.trim()
        : "";
    const existingPendingOrder = existingOrderNumber
      ? await getOrderByNumber(existingOrderNumber)
      : undefined;
    const canReuseExisting =
      existingPendingOrder &&
      existingPendingOrder.status === "PLACED" &&
      existingPendingOrder.paymentStatus !== "CAPTURED";

    const orderNumber = canReuseExisting
      ? existingPendingOrder.orderNumber
      : await generateUniqueOrderNumber();

    const razorpayOrder = await createRazorpayOrder({
      amountInRupees: totalAmount,
      orderNumber,
      customerEmail,
      customerPhone,
      notes: {
        customerName,
        itemCount: String(normalizedItems.length),
      },
    });

    const orderRecord: OrderRecord = {
      id: canReuseExisting ? existingPendingOrder.id : `ord_${Date.now()}`,
      orderNumber,
      userId,
      customerName,
      customerEmail,
      customerPhone,
      shippingAddress: {
        line1,
        ...(line2 ? { line2 } : {}),
        city,
        state,
        postalCode,
        country,
      },
      items: normalizedItems,
      subtotal,
      taxAmount,
      shippingFee,
      totalAmount,
      currency: "INR",
      status: "PLACED",
      proofStatus: "PENDING",
      courierName: "Shiprocket / BlueDart Air",
      paymentMethod: "Razorpay (Pending)",
      paymentStatus: "PENDING",
      razorpayOrderId: razorpayOrder.id,
      paymentError: undefined,
      createdAt: canReuseExisting
        ? existingPendingOrder.createdAt
        : new Date().toISOString(),
    };

    await saveOrder(orderRecord);

    return NextResponse.json({
      success: true,
      orderNumber,
      razorpayOrderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
      keyId: getPublicRazorpayKeyId(),
      mockMode: razorpayOrder.mockMode,
    });
  } catch (err: unknown) {
    console.error("Order creation error:", err);
    const message =
      err instanceof Error ? err.message : "Failed to initiate checkout order.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
