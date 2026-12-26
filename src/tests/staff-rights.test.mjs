/**
 * Every staff route that changes something says which permission it needs (packages/events/src/permissions.js).
 * Run: cd services/seller-service && node --test --test-force-exit src/tests/staff-rights.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { routesOf, watchMounts, withoutPermission } from '../../../../tests/e2e/staffRoutes.mjs';

watchMounts(express);
Object.assign(process.env, { NODE_ENV: 'test', JWT_SECRET: 'test-secret-only-for-this-test', ADMIN_JWT_SECRET: 'test-secret-only-for-this-test', KAFKA_BROKERS: '127.0.0.1:1' });
const { default: admin } = await import('../modules/admin/index.js');
const { default: payments } = await import('../modules/seller/routes/paymentRoutes.js');

test('every staff route that changes something names a permission', () => {
    const routes = [...routesOf(admin), ...routesOf(payments, '/payments')];
    assert.ok(routes.length > 5, `only ${routes.length} routes found`);
    assert.deepEqual(withoutPermission(routes), ['POST /auth/', 'POST /auth/forgot', 'POST /auth/reset'], 'only signing in is open');
});
