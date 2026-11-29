"use server";

import { requireActionContext } from "@/lib/action-utils";
import { hasPermission } from "@/lib/permissions";
import { withTenantRLS } from "@/lib/rls";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";
import { PaymentMethod, ProductCategory } from "@prisma/client";
import { z } from "zod";

const ProductSchema = z.object({
  name: z.string().trim().min(1, "Product name is required").max(120),
  description: z.string().trim().max(500).optional().nullable(),
  category: z.nativeEnum(ProductCategory),
  price: z.coerce.number().finite().positive("Price must be greater than 0").max(10_000_000),
  stock: z.coerce
    .number()
    .finite()
    .int()
    .min(0, "Stock cannot be negative")
    .max(1_000_000)
    .default(0),
  gstRate: z.coerce.number().finite().min(0).max(100).optional(),
  sku: z.string().trim().max(64).optional().nullable(),
  image: z.string().trim().max(500).optional().nullable(),
});

const ProcessSaleSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
        quantity: z.number().finite().int().min(1).max(10000),
      }),
    )
    .min(1, "Cart is empty")
    .max(100),
  customerId: z.string().trim().min(1).optional(),
  customerName: z.string().trim().max(120).optional(),
  customerPhone: z.string().trim().max(25).optional(),
  paymentMethod: z.nativeEnum(PaymentMethod),
  discount: z.coerce
    .number()
    .finite()
    .min(0, "Discount cannot be negative")
    .max(10_000_000)
    .optional(),
});

export async function getInventoryItems(page = 1, limit = 10, search = "") {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:inventory")) {
      return { success: false, error: "Unauthorized" };
    }

    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;
    const whereClause: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      whereClause.tenantId = ctx.tenantId!;
    }
    if (search) {
      whereClause.name = { contains: search, mode: "insensitive" };
    }

    const [items, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.product.findMany({
          where: whereClause,
          orderBy: { name: "asc" },
          skip,
          take: safeLimit,
        }),
        tx.product.count({ where: whereClause }),
      ]),
    );

    return {
      success: true,
      data: serializeData({
        items,
        pagination: { total, pages: Math.ceil(total / safeLimit), page, limit: safeLimit },
      }),
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function updateInventoryQuantity(id: string, newQuantity: number) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:inventory")) {
      return { success: false, error: "Unauthorized" };
    }
    if (!Number.isInteger(newQuantity) || newQuantity < 0 || newQuantity > 1_000_000) {
      return { success: false, error: "Stock quantity must be a non-negative integer" };
    }

    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.product.findFirst({ where });
      if (!existing) return null;

      const item = await tx.product.update({
        where: { id: existing.id },
        data: { stock: newQuantity },
      });
      return { existing, item };
    });

    if (!outcome) {
      return { success: false, error: "Product not found" };
    }

    revalidatePath("/admin/inventory");
    if (outcome.existing.tenantId) {
      await triggerRealtimeEvent(
        `private-tenant-${outcome.existing.tenantId}`,
        "inventory:updated",
        {
          productId: outcome.item.id,
          stock: outcome.item.stock,
        },
      );
    }
    return { success: true, data: serializeData(outcome.item) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Processes a product sale (POS) with strict Zod input validation, server-side pricing/GST calculation,
 * quantity aggregation, atomic stock decrement, and nullable walk-in customer support.
 */
export async function processSale(data: {
  items: { productId: string; quantity: number; price?: number }[];
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  paymentMethod: any;
  subtotal?: number;
  tax?: number;
  discount?: number;
  total?: number;
}) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:inventory")) {
      return { success: false, error: "Unauthorized" };
    }

    const parsed = ProcessSaleSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;

    const tenantId = ctx.tenantId;

    // Aggregate quantities per productId so duplicate cart lines cannot bypass stock checks
    const aggregatedMap = new Map<string, number>();
    for (const item of input.items) {
      aggregatedMap.set(item.productId, (aggregatedMap.get(item.productId) || 0) + item.quantity);
    }

    const productIds = Array.from(aggregatedMap.keys());
    const requestedDiscount = input.discount ?? 0;

    const sale = await withTenantRLS(ctx.rlsScope, async (tx) => {
      // 1. Validate customer ownership if provided
      let verifiedMemberId: string | null = null;
      if (input.customerId) {
        const customer = await tx.member.findFirst({
          where: {
            id: input.customerId,
            deletedAt: null,
            ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
          },
          select: { id: true },
        });
        if (!customer) {
          throw new Error("Customer member not found in this gym.");
        }
        verifiedMemberId = customer.id;
      }

      // 2. Fetch authoritative prices & GST rates from DB
      const products = await tx.product.findMany({
        where: {
          id: { in: productIds },
          isActive: true,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
        },
      });

      if (products.length !== productIds.length) {
        throw new Error("One or more products were not found or are inactive.");
      }

      const productById = new Map<string, (typeof products)[number]>(
        products.map((p: (typeof products)[number]) => [p.id, p]),
      );

      let serverSubtotal = 0;
      let serverTax = 0;
      const saleItemsData: Array<{
        productId: string;
        quantity: number;
        price: number;
        total: number;
        tenantId: string | null;
      }> = [];

      for (const [productId, qty] of aggregatedMap.entries()) {
        const product = productById.get(productId)!;
        const unitPrice = Number(product.price);
        const gstRate = Number(product.gstRate || 0);
        const lineSubtotal = unitPrice * qty;
        const lineTax = (lineSubtotal * gstRate) / 100;

        serverSubtotal += lineSubtotal;
        serverTax += lineTax;
        saleItemsData.push({
          productId,
          quantity: qty,
          price: unitPrice,
          total: lineSubtotal,
          tenantId: product.tenantId ?? tenantId,
        });

        // 3. Atomic stock check & decrement
        const updated = await tx.product.updateMany({
          where: {
            id: productId,
            stock: { gte: qty },
            isActive: true,
            ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
          },
          data: {
            stock: { decrement: qty },
          },
        });

        if (updated.count === 0) {
          throw new Error(`Insufficient stock for product: ${product.name}`);
        }
      }

      // Enforce discount bounds (max 50% for non-admin receptionists; max 100% subtotal for ADMIN/SUPER_ADMIN)
      const maxAllowedDiscount =
        ctx.role === "ADMIN" || ctx.role === "SUPER_ADMIN" ? serverSubtotal : serverSubtotal * 0.5;
      const appliedDiscount = Math.min(requestedDiscount, maxAllowedDiscount);
      const serverTotal = Math.max(0, serverSubtotal + serverTax - appliedDiscount);

      // 4. Create the Sale with server-computed totals
      const newSale = await tx.sale.create({
        data: {
          subtotal: serverSubtotal,
          tax: serverTax,
          discount: appliedDiscount,
          total: serverTotal,
          paymentMethod: input.paymentMethod,
          customerId: verifiedMemberId,
          customerName: input.customerName,
          customerPhone: input.customerPhone,
          tenantId,
          items: {
            create: saleItemsData,
          },
        },
      });

      // 5. Create Payment record (memberId is nullable for walk-ins)
      await tx.payment.create({
        data: {
          memberId: verifiedMemberId,
          branchId: ctx.branchId || null,
          tenantId,
          amount: serverSubtotal,
          tax: serverTax,
          discount: appliedDiscount,
          total: serverTotal,
          method: input.paymentMethod,
          type: "PRODUCT",
          status: "COMPLETED",
          receiptNo: `REC-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
          saleId: newSale.id,
          description: `Sale of ${saleItemsData.length} product(s)`,
        },
      });

      return newSale;
    });

    revalidatePath("/admin/inventory");
    revalidatePath("/admin/payments");

    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "inventory:updated", {
        saleId: sale.id,
        productIds,
      });
    }

    return { success: true, data: serializeData(sale) };
  } catch (error: unknown) {
    console.error("Sale processing failed:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to process sale",
    };
  }
}

export async function getProductById(id: string) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:inventory")) {
      return { success: false, error: "Unauthorized" };
    }
    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }
    const product = await withTenantRLS(ctx.rlsScope, (tx) => tx.product.findFirst({ where }));
    if (!product) return { success: false, error: "Product not found" };
    return { success: true, data: serializeData(product) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createProduct(data: any) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:inventory")) {
      return { success: false, error: "Unauthorized" };
    }
    const parsed = ProductSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;
    const tenantId = ctx.tenantId;

    const product = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.product.create({
        data: {
          name: input.name,
          description: input.description ?? undefined,
          category: input.category,
          price: input.price,
          stock: input.stock,
          ...(input.gstRate !== undefined ? { gstRate: input.gstRate } : {}),
          barcode: input.sku || null,
          image: input.image || null,
          tenantId,
        },
      }),
    );

    revalidatePath("/admin/inventory");
    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "inventory:updated", {
        productId: product.id,
        action: "CREATE",
      });
    }
    return { success: true, data: serializeData(product) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function updateProduct(id: string, data: any) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:inventory")) {
      return { success: false, error: "Unauthorized" };
    }
    const parsed = ProductSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;

    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.product.findFirst({ where });
      if (!existing) return null;

      const product = await tx.product.update({
        where: { id: existing.id },
        data: {
          name: input.name,
          description: input.description ?? undefined,
          category: input.category,
          price: input.price,
          stock: input.stock,
          ...(input.gstRate !== undefined ? { gstRate: input.gstRate } : {}),
          barcode: input.sku || null,
          image: input.image || null,
        },
      });
      return { existing, product };
    });

    if (!outcome) return { success: false, error: "Product not found" };

    revalidatePath("/admin/inventory");
    if (outcome.existing.tenantId) {
      await triggerRealtimeEvent(
        `private-tenant-${outcome.existing.tenantId}`,
        "inventory:updated",
        {
          productId: outcome.product.id,
          action: "UPDATE",
        },
      );
    }
    return { success: true, data: serializeData(outcome.product) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function deleteProduct(id: string) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:inventory")) {
      return { success: false, error: "Unauthorized" };
    }
    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const existing = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const found = await tx.product.findFirst({ where });
      if (!found) return null;
      await tx.product.delete({ where: { id: found.id } });
      return found;
    });

    if (!existing) return { success: false, error: "Product not found" };

    revalidatePath("/admin/inventory");
    if (existing.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${existing.tenantId}`, "inventory:updated", {
        productId: existing.id,
        action: "DELETE",
      });
    }
    return { success: true };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
