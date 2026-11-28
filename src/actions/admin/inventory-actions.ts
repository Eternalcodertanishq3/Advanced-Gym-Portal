"use server";

import { auth } from "@/auth";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getInventoryItems(page = 1, limit = 10, search = "") {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:inventory")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;
    const whereClause: any = {};
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      whereClause.tenantId = session.user.tenantId;
    }
    if (search) {
      whereClause.name = { contains: search, mode: "insensitive" };
    }

    const [items, total] = await Promise.all([
      prisma.product.findMany({
        where: whereClause,
        orderBy: { name: "asc" },
        skip,
        take: safeLimit,
      }),
      prisma.product.count({ where: whereClause }),
    ]);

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
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:inventory")) {
    return { success: false, error: "Unauthorized" };
  }
  if (!Number.isInteger(newQuantity) || newQuantity < 0) {
    return { success: false, error: "Stock quantity must be a non-negative integer" };
  }
  try {
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }
    const existing = await prisma.product.findFirst({ where });
    if (!existing) {
      return { success: false, error: "Product not found" };
    }

    const item = await prisma.product.update({
      where: { id: existing.id },
      data: { stock: newQuantity },
    });

    revalidatePath("/admin/inventory");
    if (existing.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${existing.tenantId}`, "inventory:updated", {
        productId: item.id,
        stock: item.stock,
      });
    }
    return { success: true, data: serializeData(item) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Processes a product sale (POS) with server-side pricing/GST calculation,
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
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:inventory")) {
    return { success: false, error: "Unauthorized" };
  }

  if (!data.items || data.items.length === 0) {
    return { success: false, error: "Cart is empty" };
  }

  try {
    const tenantId = session.user.tenantId || null;
    const { withTenantRLS } = await import("@/lib/rls");

    // Aggregate quantities per productId so duplicate cart lines cannot bypass stock checks
    const aggregatedMap = new Map<string, number>();
    for (const item of data.items) {
      if (!item.productId || !Number.isInteger(item.quantity) || item.quantity <= 0) {
        return { success: false, error: "Invalid product quantity requested." };
      }
      aggregatedMap.set(item.productId, (aggregatedMap.get(item.productId) || 0) + item.quantity);
    }

    const productIds = Array.from(aggregatedMap.keys());
    const requestedDiscount = Math.max(0, Number(data.discount || 0));

    const sale = await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      // 1. Validate customer ownership if provided
      let verifiedMemberId: string | null = null;
      if (data.customerId) {
        const customer = await tx.member.findFirst({
          where: {
            id: data.customerId,
            deletedAt: null,
            ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { tenantId } : {}),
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
          ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { tenantId } : {}),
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
        });

        // 3. Atomic stock check & decrement
        const updated = await tx.product.updateMany({
          where: {
            id: productId,
            stock: { gte: qty },
            isActive: true,
            ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { tenantId } : {}),
          },
          data: {
            stock: { decrement: qty },
          },
        });

        if (updated.count === 0) {
          throw new Error(`Insufficient stock for product: ${product.name}`);
        }
      }

      const appliedDiscount = Math.min(requestedDiscount, serverSubtotal);
      const serverTotal = Math.max(0, serverSubtotal + serverTax - appliedDiscount);

      // 4. Create the Sale with server-computed totals
      const newSale = await tx.sale.create({
        data: {
          subtotal: serverSubtotal,
          tax: serverTax,
          discount: appliedDiscount,
          total: serverTotal,
          paymentMethod: data.paymentMethod,
          customerId: verifiedMemberId,
          customerName: data.customerName,
          customerPhone: data.customerPhone,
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
          branchId: session.user.branchId || null,
          tenantId,
          amount: serverSubtotal,
          tax: serverTax,
          discount: appliedDiscount,
          total: serverTotal,
          method: data.paymentMethod,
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
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:inventory")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }
    const product = await prisma.product.findFirst({ where });
    if (!product) return { success: false, error: "Product not found" };
    return { success: true, data: serializeData(product) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createProduct(data: any) {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:inventory")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId || null;
    const product = await prisma.product.create({
      data: {
        name: data.name,
        description: data.description,
        category: data.category,
        price: data.price,
        stock: Number(data.stock || 0),
        barcode: data.sku || null,
        image: data.image || null,
        tenantId,
      },
    });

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
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:inventory")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }
    const existing = await prisma.product.findFirst({ where });
    if (!existing) return { success: false, error: "Product not found" };

    const product = await prisma.product.update({
      where: { id: existing.id },
      data: {
        name: data.name,
        description: data.description,
        category: data.category,
        price: data.price,
        stock: Number(data.stock),
        barcode: data.sku || null,
        image: data.image || null,
      },
    });

    revalidatePath("/admin/inventory");
    if (existing.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${existing.tenantId}`, "inventory:updated", {
        productId: product.id,
        action: "UPDATE",
      });
    }
    return { success: true, data: serializeData(product) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function deleteProduct(id: string) {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:inventory")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }
    const existing = await prisma.product.findFirst({ where });
    if (!existing) return { success: false, error: "Product not found" };

    await prisma.product.delete({
      where: { id: existing.id },
    });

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
