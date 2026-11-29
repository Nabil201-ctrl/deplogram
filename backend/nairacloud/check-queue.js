const Redis = require('ioredis');

const redis = new Redis({
  host: 'localhost',
  port: 6379,
  password: 'gQAAAAAABEakAAIgcDIzOTNlZDkyNmU2Mjk0ODc3YTRjNjYyOTQ2NzkwMTM5MQ',
  maxRetriesPerRequest: 3,
  connectTimeout: 5000,
});

async function check() {
  try {
    const keys = await redis.keys('bull:node-onboarding:*');
    console.log('Queue keys:', keys);
    
    for (const key of keys) {
      const type = await redis.type(key);
      console.log(`${key} (${type}):`);
      if (type === 'list') {
        const items = await redis.lrange(key, 0, -1);
        console.log('  Items:', items.length);
        for (const item of items.slice(0, 3)) {
          console.log('  ', item.substring(0, 200));
        }
      } else if (type === 'zset') {
        const items = await redis.zrange(key, 0, -1);
        console.log('  Items:', items.length);
        for (const item of items.slice(0, 3)) {
          console.log('  ', item.substring(0, 200));
        }
      } else if (type === 'hash') {
        const items = await redis.hgetall(key);
        console.log('  Fields:', Object.keys(items).length);
      } else {
        const val = await redis.get(key);
        console.log('  Value:', val ? val.substring(0, 200) : 'null');
      }
    }
  } catch (e) {
    console.error('Error:', e.message);
  } finally {
    await redis.quit();
  }
}

check().catch(console.error);
