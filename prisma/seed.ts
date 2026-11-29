import { PrismaClient } from '@prisma/client';
import bcryptjs from 'bcryptjs';

const prisma = new PrismaClient();

function isLocalDatabaseUrl(dbUrl: string | undefined): boolean {
  if (!dbUrl) return true;
  try {
    const parsed = new URL(dbUrl);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  } catch {
    return dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');
  }
}

async function main() {
  const isProd = process.env.NODE_ENV === 'production';
  const isLocalDb = isLocalDatabaseUrl(process.env.DATABASE_URL);
  const seedPassword = process.env.SEED_SUPER_ADMIN_PASSWORD;

  if (isProd && (!seedPassword || process.env.ALLOW_PROD_SEED !== 'true')) {
    throw new Error(
      'Refusing to seed in production without ALLOW_PROD_SEED=true and SEED_SUPER_ADMIN_PASSWORD.',
    );
  }

  if (!isLocalDb && !seedPassword) {
    throw new Error(
      'Refusing to seed a non-local database without SEED_SUPER_ADMIN_PASSWORD explicitly set.',
    );
  }

  const rawPassword = seedPassword || 'GymFlowSuper123!';
  const adminEmail = (process.env.SEED_SUPER_ADMIN_EMAIL || 'admin@gymflow.io').trim().toLowerCase();
  const password = await bcryptjs.hash(rawPassword, 12);

  // 1. Create SaaS Plans
  const plansData = [
    {
      name: 'Free Trial',
      price: 0,
      interval: 'MONTHLY',
      maxBranches: 1,
      maxMembers: 50,
      features: ['Basic Attendance', 'Single Branch', 'Member Directory'],
    },
    {
      name: 'Growth Plan',
      price: 4999,
      interval: 'MONTHLY',
      maxBranches: 3,
      maxMembers: 500,
      features: ['Multi-Branch Scoping', 'POS & Inventory', 'Trainer Assigning', 'SMS & WhatsApp Broadcasts'],
    },
    {
      name: 'Elite Enterprise',
      price: 9999,
      interval: 'MONTHLY',
      maxBranches: 10,
      maxMembers: 5000,
      features: ['Unlimited Branches', 'Dedicated Storage Bucket', 'API Integrations', 'Custom Domain Support'],
    },
  ];

  const plans = [];
  for (const plan of plansData) {
    let createdPlan = await prisma.saaSPlan.findFirst({
      where: { name: plan.name },
    });
    if (!createdPlan) {
      createdPlan = await prisma.saaSPlan.create({
        data: {
          name: plan.name,
          price: plan.price,
          interval: plan.interval,
          maxBranches: plan.maxBranches,
          maxMembers: plan.maxMembers,
          features: plan.features,
        },
      });
    }
    plans.push(createdPlan);
  }

  // 2. Create Demo Tenant linked to Growth Plan
  const demoTenant = await prisma.tenant.upsert({
    where: { subdomain: 'demo' },
    update: {},
    create: {
      name: 'GymFlow Demo Gym',
      subdomain: 'demo',
      currency: 'INR',
      locale: 'en-IN',
      saasPlanId: plans[1].id,
      saasStatus: 'ACTIVE',
    },
  });

  // 3. Create Super Admin User linked to Demo Tenant
  let adminPhone = process.env.SEED_SUPER_ADMIN_PHONE || '9876543210';
  const existingPhoneUser = await prisma.user.findUnique({
    where: { phone: adminPhone },
  });
  if (existingPhoneUser && existingPhoneUser.email !== adminEmail) {
    adminPhone = '9876543211'; // Fallback if primary phone belongs to another user
  }

  const superAdmin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {
      phone: adminPhone,
      role: 'SUPER_ADMIN',
      status: 'ACTIVE',
      tenantId: demoTenant.id,
    },
    create: {
      email: adminEmail,
      firstName: 'Super',
      lastName: 'Admin',
      phone: adminPhone,
      password: password,
      role: 'SUPER_ADMIN',
      status: 'ACTIVE',
      tenantId: demoTenant.id,
      superAdmin: {
        create: {},
      },
    },
  });

  // Ensure SuperAdmin record is linked
  await prisma.superAdmin.upsert({
    where: { userId: superAdmin.id },
    update: {},
    create: {
      userId: superAdmin.id,
    },
  });

  console.log('Seeding completed successfully:', {
    plansCreated: plans.length,
    demoTenantId: demoTenant.id,
    superAdminId: superAdmin.id,
  });
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
