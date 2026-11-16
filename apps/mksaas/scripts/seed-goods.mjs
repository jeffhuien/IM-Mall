/**
 * 生成随机商品和 SKU 的种子脚本
 *
 * 用法：pnpm db:seed
 *
 * 会随机生成 100 个商品，每个商品按模板生成随机规格组合（颜色 × 尺码），
 * 每个组合一条 goods_sku，库存/价格随机。可重复运行，SKU 编码带批次号保证唯一。
 */
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL 未设置，请通过 --env-file=.env 运行');
  process.exit(1);
}

const sql = postgres(url, { prepare: false });

const GOODS_COUNT = 100;

const randomInt = (min, max) =>
  Math.floor(Math.random() * (max - min + 1)) + min;

const pick = (list) => list[Math.floor(Math.random() * list.length)];

const shuffle = (list) =>
  list
    .map((value) => ({ value, key: Math.random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ value }) => value);

const chance = (probability) => Math.random() < probability;

const pickWeighted = (entries) => {
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = Math.random() * total;
  for (const [value, weight] of entries) {
    roll -= weight;
    if (roll <= 0) return value;
  }
  return entries[entries.length - 1][0];
};

const templates = [
  {
    name: '纯棉T恤',
    price: [4900, 9900],
    colors: ['红', '蓝', '黑', '白'],
    sizes: ['S', 'M', 'L', 'XL'],
  },
  {
    name: '连帽卫衣',
    price: [9900, 19900],
    colors: ['黑', '灰', '藏青'],
    sizes: ['M', 'L', 'XL'],
  },
  {
    name: '运动鞋',
    price: [19900, 49900],
    colors: ['黑', '白'],
    sizes: ['39', '40', '41', '42', '43'],
  },
  {
    name: '保温杯',
    price: [3900, 8900],
    colors: ['银', '黑', '粉'],
    sizes: [],
  },
  {
    name: '双肩包',
    price: [8900, 29900],
    colors: ['黑', '灰', '军绿'],
    sizes: [],
  },
  {
    name: '帆布袋',
    price: [1900, 4900],
    colors: ['米白', '黑'],
    sizes: [],
  },
  {
    name: '精装笔记本',
    price: [900, 2900],
    colors: [],
    sizes: [],
  },
  {
    name: '陶瓷马克杯',
    price: [2900, 6900],
    colors: ['白', '蓝'],
    sizes: [],
  },
];

const descriptions = [
  '精选材质，日常使用舒适耐用',
  '简约设计，适合通勤和休闲场合',
  '做工细致，细节处理到位',
  '轻便易携带，性价比之选',
  '经典百搭款，四季可穿',
  '注：商品信息为随机生成的演示数据',
];

async function findOrCreateUser() {
  const [existing] = await sql`
    select id from "user" order by created_at limit 1
  `;
  if (existing) return existing;

  const [seedUser] = await sql`
    select id from "user" where email = 'seed-seller@example.com'
  `;
  if (seedUser) return seedUser;

  const id = uuidv7();
  await sql`
    insert into "user" (id, name, email, email_verified, created_at, updated_at, role)
    values (
      ${id},
      'Seed Seller',
      'seed-seller@example.com',
      true,
      now(),
      now(),
      'admin'
    )
  `;
  console.log('已创建种子用户 seed-seller@example.com');
  return { id };
}

const user = await findOrCreateUser();
const batch = Date.now().toString(36);

const goodsRows = [];
const skuRows = [];

for (let index = 0; index < GOODS_COUNT; index++) {
  const template = pick(templates);
  const goodsId = uuidv7();
  const basePrice = randomInt(template.price[0], template.price[1]);
  const status = pickWeighted([
    ['active', 70],
    ['draft', 20],
    ['archived', 10],
  ]);

  const colors = shuffle(template.colors).slice(
    0,
    randomInt(0, template.colors.length)
  );
  const sizes = shuffle(template.sizes).slice(
    0,
    randomInt(0, template.sizes.length)
  );

  let combinations;
  if (colors.length === 0 && sizes.length === 0) {
    combinations = [{}];
  } else {
    combinations = [];
    for (const color of colors.length > 0 ? colors : ['']) {
      for (const size of sizes.length > 0 ? sizes : ['']) {
        const attributes = {};
        if (color) attributes.color = color;
        if (size) attributes.size = size;
        combinations.push(attributes);
      }
    }
  }

  goodsRows.push({
    id: goodsId,
    userId: user.id,
    name: `${template.name} ${String(index + 1).padStart(3, '0')}`,
    price: basePrice,
    description: pick(descriptions),
    image: chance(0.7) ? `https://picsum.photos/seed/${goodsId}/400/400` : null,
    status,
  });

  combinations.forEach((attributes, skuIndex) => {
    const hasOwnPrice = chance(0.3);
    skuRows.push({
      id: uuidv7(),
      goodsId,
      sku: `SEED-${batch}-${String(index + 1).padStart(3, '0')}-${String(
        skuIndex + 1
      ).padStart(2, '0')}`,
      attributes,
      price: hasOwnPrice
        ? Math.max(0, basePrice + randomInt(-1000, 2000))
        : null,
      stock: chance(0.1) ? 0 : randomInt(1, 120),
      enabled: chance(0.95),
    });
  });
}

await sql.begin(async (tx) => {
  for (const row of goodsRows) {
    await tx`
      insert into goods (id, user_id, name, price, description, image, status)
      values (
        ${row.id},
        ${row.userId},
        ${row.name},
        ${row.price},
        ${row.description},
        ${row.image},
        ${row.status}
      )
    `;
  }

  for (const row of skuRows) {
    await tx`
      insert into goods_sku (id, goods_id, sku, attributes, price, stock, enabled)
      values (
        ${row.id},
        ${row.goodsId},
        ${row.sku},
        ${sql.json(row.attributes)},
        ${row.price},
        ${row.stock},
        ${row.enabled}
      )
    `;
  }
});

console.log(`已生成 ${goodsRows.length} 个商品，${skuRows.length} 条 SKU`);

await sql.end();
