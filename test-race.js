#!/usr/bin/env node

/**
 * Скрипт для проверки защиты от race condition
 * 
 * Как работает:
 * 1. Создаёт новую заявку
 * 2. Назначает её на мастера
 * 3. Отправляет два параллельных запроса "Взять в работу"
 * 4. Проверяет, что только один запрос успешен
 */

const BASE_URL = 'http://localhost:3000';

async function createRequest() {
  const res = await fetch(`${BASE_URL}/api/requests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientName: 'Тестовый клиент',
      phone: '+79990000000',
      address: 'ул. Тестовая, 1',
      problemText: 'Проверка race condition'
    })
  });
  return await res.json();
}

async function assignMaster(requestId, masterId) {
  const res = await fetch(`${BASE_URL}/api/requests/${requestId}/assign`, {
    method: 'PATCH',
    headers: { 
      'Content-Type': 'application/json',
      'X-User-Id': '1' // dispatcher1
    },
    body: JSON.stringify({ masterId })
  });
  return await res.json();
}

async function startWork(requestId, masterId) {
  const res = await fetch(`${BASE_URL}/api/requests/${requestId}/start`, {
    method: 'PATCH',
    headers: { 'X-User-Id': String(masterId) }
  });
  return { 
    status: res.status, 
    data: await res.json().catch(() => ({ error: 'Parse error' }))
  };
}

async function testRaceCondition() {
  console.log('🧪 Тест защиты от race condition\n');
  
  // Шаг 1: Создаём заявку
  console.log('1. Создание заявки...');
  const request = await createRequest();
  console.log(`   ✅ Заявка #${request.id} создана (статус: ${request.status})`);
  
  // Шаг 2: Назначаем на мастера
  console.log('2. Назначение мастера...');
  const masterId = 3; // master1
  const assigned = await assignMaster(request.id, masterId);
  console.log(`   ✅ Заявка назначена (статус: ${assigned.status})`);
  
  // Шаг 3: Параллельные запросы "Взять в работу"
  console.log('3. Параллельные запросы "Взять в работу"...');
  console.log('   📤 Отправка двух запросов одновременно...\n');
  
  const [result1, result2] = await Promise.all([
    startWork(request.id, masterId),
    startWork(request.id, masterId)
  ]);
  
  console.log('   Результаты:');
  console.log(`   Запрос 1: ${result1.status} ${result1.status === 200 ? '✅' : '❌'}`);
  console.log(`             ${JSON.stringify(result1.data)}`);
  console.log(`   Запрос 2: ${result2.status} ${result2.status === 200 ? '✅' : '❌'}`);
  console.log(`             ${JSON.stringify(result2.data)}\n`);
  
  // Шаг 4: Проверка результата
  console.log('4. Проверка результата...');
  
  const successCount = [result1, result2].filter(r => r.status === 200).length;
  const conflictCount = [result1, result2].filter(r => r.status === 409).length;
  
  if (successCount === 1 && conflictCount === 1) {
    console.log('   ✅ ТЕСТ ПРОЙДЕН: Один запрос успешен, второй отклонён (409 Conflict)');
    console.log('   ✅ Защита от race condition работает корректно!\n');
    process.exit(0);
  } else if (successCount === 2) {
    console.log('   ❌ ТЕСТ ПРОВАЛЕН: Оба запроса успешны — это ошибка!');
    console.log('   ❌ Заявка могла быть "сломана" параллельными запросами.\n');
    process.exit(1);
  } else {
    console.log('   ⚠️  Неожиданный результат');
    console.log(`   Успешных: ${successCount}, Конфликтов: ${conflictCount}\n`);
    process.exit(1);
  }
}

// Проверка доступности сервера
async function checkServer() {
  try {
    await fetch(`${BASE_URL}/api/users`);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  console.log('🔍 Проверка доступности сервера...');
  const serverAvailable = await checkServer();
  
  if (!serverAvailable) {
    console.log('❌ Сервер недоступен!');
    console.log('   Запустите сервер: npm start');
    console.log('   URL: http://localhost:3000\n');
    process.exit(1);
  }
  
  console.log('✅ Сервер доступен\n');
  await testRaceCondition();
}

main();
