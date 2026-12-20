import { beforeAll, describe, expect, test } from 'bun:test';
import * as path from 'node:path';
import {
  ArchRuleError,
  loadArchProject,
  type ArchProject,
  type ComponentShouldNot,
  type FileShouldNot,
  type RouteShouldNot,
} from '../../lib/arch';
import { AUDIT_MAP_KEY, SERVICE_META_KEY, TX_RECORD_KEY } from './fixtures/clean-app/src/meta';
import { BaseDomainService } from './fixtures/clean-app/src/services/UserService';
import { AuthMiddleware } from './fixtures/clean-app/src/middlewares/AuthMiddleware';
import { TX_KEY } from './fixtures/violating-app/src/meta';

const CLEAN_FIXTURE = path.join(import.meta.dir, 'fixtures', 'clean-app');
const VIOLATING_FIXTURE = path.join(import.meta.dir, 'fixtures', 'violating-app');

type HasKey<T, K extends string> = K extends keyof T ? true : false;
const assertType = <T extends true>(_value: T): void => {};

let cleanApp: ArchProject;
let badApp: ArchProject;

beforeAll(async () => {
  cleanApp = await loadArchProject({ root: CLEAN_FIXTURE, sourceFolder: 'src', rootFile: 'src/index.ts' });
  badApp = await loadArchProject({ root: VIOLATING_FIXTURE, sourceFolder: 'src', rootFile: 'src/index.ts' });
});

describe('selections and filters', () => {
  test('selections are immutable, lazy, and support combinators', () => {
    const base = cleanApp.services();
    const withoutRepos = base.except(cleanApp.repositories());
    const onlyRepos = base.and(cleanApp.repositories());
    const combined = cleanApp.controllers().or(cleanApp.configs());

    expect(base.toArray().some((c) => c.name === 'UserRepository')).toBe(true);
    expect(withoutRepos.toArray().some((c) => c.name === 'UserRepository')).toBe(false);
    expect(onlyRepos.toArray().map((c) => c.name)).toEqual(['UserRepository']);
    expect(
      combined
        .toArray()
        .map((c) => c.name)
        .sort(),
    ).toEqual(['AdminController', 'AppConfig', 'HealthController']);

    expect(
      cleanApp
        .components()
        .inFolder('src/services/**')
        .named('User*')
        .toArray()
        .map((c) => c.name),
    ).toEqual(['UserService']);
    expect(
      cleanApp
        .components()
        .extending(BaseDomainService)
        .toArray()
        .map((c) => c.name),
    ).toEqual(['UserService']);
    expect(
      cleanApp
        .components()
        .implementing('Greeter')
        .toArray()
        .map((c) => c.name),
    ).toEqual(['EnglishGreeter']);
    expect(
      cleanApp
        .components()
        .withMetadata(SERVICE_META_KEY)
        .toArray()
        .map((c) => c.name),
    ).toEqual(['UserService']);
    expect(
      cleanApp
        .components()
        .that('is prototype', (c) => c.scope === 'prototype')
        .toArray()
        .map((c) => c.name),
    ).toEqual(['RequestContextHelper']);

    expect(cleanApp.routes().method('POST').of(cleanApp.controllers()).toArray()).toHaveLength(1);
    expect(cleanApp.routes().path('/admin/**').toArray()).toHaveLength(2);
    expect(
      cleanApp
        .files()
        .inFolder('src/config/**')
        .named('App*.ts')
        .toArray()
        .map((f) => f.path),
    ).toEqual(['src/config/AppConfig.ts']);
    expect(
      cleanApp
        .methods()
        .of(cleanApp.services())
        .withMetadata(TX_RECORD_KEY)
        .toArray()
        .map((m) => m.name),
    ).toEqual(['listUsers']);
    expect(
      cleanApp
        .methods()
        .withMetadata(AUDIT_MAP_KEY)
        .toArray()
        .map((m) => m.name),
    ).toEqual(['listUsers']);
  });

  test('shouldNot() omits conditions with no useful negation', () => {
    assertType<HasKey<ComponentShouldNot, 'beFreeOfCycles'> extends false ? true : false>(true);
    assertType<HasKey<ComponentShouldNot, 'onlyDependOn'> extends false ? true : false>(true);
    assertType<HasKey<ComponentShouldNot, 'onlyBeDependedOnBy'> extends false ? true : false>(true);
    assertType<HasKey<ComponentShouldNot, 'resolveInjections'> extends false ? true : false>(true);
    assertType<HasKey<ComponentShouldNot, 'useEveryInjection'> extends false ? true : false>(true);
    assertType<HasKey<ComponentShouldNot, 'haveAtMostDependencies'> extends false ? true : false>(true);
    assertType<HasKey<RouteShouldNot, 'beUnique'> extends false ? true : false>(true);
    assertType<HasKey<FileShouldNot, 'beFreeOfCycles'> extends false ? true : false>(true);
    assertType<HasKey<FileShouldNot, 'onlyDependOn'> extends false ? true : false>(true);
    assertType<HasKey<FileShouldNot, 'haveAtMostLines'> extends false ? true : false>(true);

    expect('beFreeOfCycles' in cleanApp.components().shouldNot()).toBe(false);
    expect('beUnique' in cleanApp.routes().shouldNot()).toBe(false);
    expect('haveAtMostLines' in cleanApp.files().shouldNot()).toBe(false);
  });
});

describe('component conditions (pass and fail with subject, file, line)', () => {
  test('dependOn (direct, via, transitive) and help line derivation', () => {
    expect(() => cleanApp.controllers().shouldNot().dependOn(cleanApp.repositories()).verify()).not.toThrow();
    expect(() =>
      cleanApp
        .controllers()
        .named('AdminController')
        .should()
        .dependOn(cleanApp.services(), { via: 'inject' })
        .verify(),
    ).not.toThrow();
    expect(() =>
      cleanApp
        .controllers()
        .named('AdminController')
        .should()
        .dependOn(cleanApp.repositories(), { transitive: true })
        .verify(),
    ).not.toThrow();

    const rule = badApp
      .controllers()
      .shouldNot()
      .dependOn(badApp.repositories())
      .because('data access goes through the domain service');

    const violations = rule.check();

    expect(violations).toHaveLength(1);
    expect(violations[0].subject).toBe('UserController');
    expect(violations[0].file).toBe('src/controllers/UserController.ts');
    expect(violations[0].line).toBe(10);
    expect(violations[0].message).toBe('UserController injects UserRepository (field userRepository)');
    expect(violations[0].help).toBe('UserService already injects UserRepository; inject UserService instead');

    let formatted = '';

    try {
      rule.verify();
    } catch (error) {
      expect(error).toBeInstanceOf(ArchRuleError);
      formatted = (error as ArchRuleError).message;
    }

    expect(formatted).toContain('Architecture rule violated: controllers should not depend on repositories');
    expect(formatted).toContain('  because data access goes through the domain service');
    expect(formatted).toContain('  UserController injects UserRepository (field userRepository)');
    expect(formatted).toContain('    src/controllers/UserController.ts:10');
    expect(formatted).toContain('    help: UserService already injects UserRepository; inject UserService instead');
    expect(formatted).toContain('1 violation');

    const transitiveViolations = cleanApp
      .controllers()
      .named('AdminController')
      .shouldNot()
      .dependOn(cleanApp.repositories(), { transitive: true })
      .check();

    expect(transitiveViolations).toHaveLength(1);
    expect(transitiveViolations[0].subject).toBe('AdminController');
    expect(transitiveViolations[0].file).toBe('src/controllers/AdminController.ts');
    expect(transitiveViolations[0].line).toBe(12);
    expect(transitiveViolations[0].message).toContain('AdminController → UserService → UserRepository');
  });

  test('onlyDependOn and onlyBeDependedOnBy', () => {
    expect(() =>
      cleanApp
        .controllers()
        .should()
        .onlyDependOn(cleanApp.services().except(cleanApp.repositories()).or(cleanApp.middlewares()))
        .verify(),
    ).not.toThrow();
    expect(() =>
      cleanApp.repositories().should().onlyBeDependedOnBy(cleanApp.services().except(cleanApp.repositories())).verify(),
    ).not.toThrow();

    const onlyDepViolations = badApp
      .controllers()
      .should()
      .onlyDependOn(badApp.services().except(badApp.repositories()))
      .check();

    expect(onlyDepViolations).toHaveLength(1);
    expect(onlyDepViolations[0].subject).toBe('UserController');
    expect(onlyDepViolations[0].file).toBe('src/controllers/UserController.ts');
    expect(onlyDepViolations[0].line).toBe(10);

    const onlyByViolations = badApp
      .repositories()
      .should()
      .onlyBeDependedOnBy(badApp.services().except(badApp.repositories()))
      .check();

    expect(onlyByViolations).toHaveLength(1);
    expect(onlyByViolations[0].subject).toBe('UserController');
    expect(onlyByViolations[0].file).toBe('src/controllers/UserController.ts');
    expect(onlyByViolations[0].line).toBe(10);
  });

  test('beDependedOn (positive and negative)', () => {
    expect(() => cleanApp.repositories().should().beDependedOn().verify()).not.toThrow();
    expect(() => cleanApp.controllers().shouldNot().beDependedOn().verify()).not.toThrow();

    const orphanViolations = badApp.services().named('OrphanService').should().beDependedOn().check();

    expect(orphanViolations).toHaveLength(1);
    expect(orphanViolations[0].subject).toBe('OrphanService');
    expect(orphanViolations[0].file).toBe('src/services/UserService.ts');
    expect(orphanViolations[0].line).toBe(31);

    const dependedOnViolations = badApp.repositories().shouldNot().beDependedOn().check();

    expect(dependedOnViolations.length).toBeGreaterThanOrEqual(2);
    expect(dependedOnViolations[0].subject).toBe('UserRepository');
    expect(dependedOnViolations[0].file).toBe('src/controllers/UserController.ts');
    expect(dependedOnViolations[0].line).toBe(10);
  });

  test('importPackage on components', () => {
    expect(() => cleanApp.services().shouldNot().importPackage('node:child_process').verify()).not.toThrow();
    expect(() =>
      cleanApp.services().named('RequestContextHelper').should().importPackage('node:path').verify(),
    ).not.toThrow();

    const pkgViolations = badApp
      .services()
      .named('UserService')
      .shouldNot()
      .importPackage('node:child_process')
      .check();

    expect(pkgViolations).toHaveLength(1);
    expect(pkgViolations[0].subject).toBe('UserService');
    expect(pkgViolations[0].file).toBe('src/services/UserService.ts');
    expect(pkgViolations[0].line).toBe(1);
  });

  test('beFreeOfCycles reports Tarjan shortest cycles', () => {
    expect(() => cleanApp.components().should().beFreeOfCycles().verify()).not.toThrow();

    const cycleViolations = badApp.components().should().beFreeOfCycles().check();

    expect(cycleViolations).toHaveLength(1);
    expect(cycleViolations[0].subject).toBe('CycleA');
    expect(cycleViolations[0].file).toBe('src/services/CycleServices.ts');
    expect(cycleViolations[0].line).toBe(7);
    expect(cycleViolations[0].message).toBe('circular dependency: CycleA → CycleB → CycleA');
  });

  test('resolveInjections allows ICoreServiceNames and empty @Strategy, fails on unknown inject', () => {
    expect(() => cleanApp.components().should().resolveInjections().verify()).not.toThrow();

    const unresolved = badApp.components().should().resolveInjections().check();

    expect(unresolved).toHaveLength(1);
    expect(unresolved[0].subject).toBe('UserService');
    expect(unresolved[0].file).toBe('src/services/UserService.ts');
    expect(unresolved[0].line).toBe(12);
    expect(unresolved[0].message).toContain('MissingDependency');
  });

  test('beExported detects non-exported decorated components', () => {
    expect(() => cleanApp.components().should().beExported().verify()).not.toThrow();

    const violations = badApp.components().should().beExported().check();

    expect(violations).toHaveLength(1);
    expect(violations[0].subject).toBe('UnexportedService');
    expect(violations[0].file).toBe('src/services/UserService.ts');
    expect(violations[0].line).toBe(38);
  });

  test('useEveryInjection allows subclass usage and flags unused fields', () => {
    expect(() => cleanApp.components().should().useEveryInjection().verify()).not.toThrow();

    const violations = badApp.services().named('UserService').should().useEveryInjection().check();

    expect(violations).toHaveLength(1);
    expect(violations[0].subject).toBe('UserService');
    expect(violations[0].file).toBe('src/services/UserService.ts');
    expect(violations[0].line).toBe(15);
    expect(violations[0].message).toContain('unusedRepo');
  });

  test('haveNameMatching, resideIn, haveScope, extend, implement, haveAtMostDependencies, satisfy', () => {
    expect(() => cleanApp.controllers().should().haveNameMatching('*Controller').verify()).not.toThrow();
    expect(() => cleanApp.controllers().should().resideIn('src/controllers/**').verify()).not.toThrow();
    expect(() =>
      cleanApp.services().named('RequestContextHelper').should().haveScope('prototype').verify(),
    ).not.toThrow();
    expect(() => cleanApp.services().named('UserService').should().extend(BaseDomainService).verify()).not.toThrow();
    expect(() => cleanApp.services().named('EnglishGreeter').should().implement('Greeter').verify()).not.toThrow();
    expect(() => cleanApp.repositories().should().haveAtMostDependencies(0).verify()).not.toThrow();
    expect(() =>
      cleanApp
        .controllers()
        .should()
        .satisfy('exported', (c) => c.exported)
        .verify(),
    ).not.toThrow();

    const nameFail = badApp
      .services()
      .named('CycleA')
      .should()
      .haveNameMatching(/Service$/)
      .check();

    expect(nameFail).toHaveLength(1);
    expect(nameFail[0]).toMatchObject({ subject: 'CycleA', file: 'src/services/CycleServices.ts', line: 5 });

    const resideFail = badApp.services().named('CycleA').should().resideIn('src/domain/**').check();

    expect(resideFail).toHaveLength(1);
    expect(resideFail[0]).toMatchObject({ subject: 'CycleA', file: 'src/services/CycleServices.ts', line: 5 });

    const scopeFail = badApp.services().named('OrphanService').should().haveScope('prototype').check();

    expect(scopeFail).toHaveLength(1);
    expect(scopeFail[0]).toMatchObject({ subject: 'OrphanService', file: 'src/services/UserService.ts', line: 31 });

    const extendFail = badApp.services().named('OrphanService').should().extend(BaseDomainService).check();

    expect(extendFail).toHaveLength(1);
    expect(extendFail[0]).toMatchObject({ subject: 'OrphanService', file: 'src/services/UserService.ts', line: 31 });

    const implFail = badApp.services().named('OrphanService').should().implement('Greeter').check();

    expect(implFail).toHaveLength(1);
    expect(implFail[0]).toMatchObject({ subject: 'OrphanService', file: 'src/services/UserService.ts', line: 31 });

    const maxDepsFail = badApp.services().named('UserService').should().haveAtMostDependencies(1).check();

    expect(maxDepsFail).toHaveLength(1);
    expect(maxDepsFail[0]).toMatchObject({ subject: 'UserService', file: 'src/services/UserService.ts', line: 7 });

    const satisfyFail = badApp
      .services()
      .named('OrphanService')
      .should()
      .satisfy('has deps', (c) => c.dependencies.length > 0)
      .check();

    expect(satisfyFail).toHaveLength(1);
    expect(satisfyFail[0]).toMatchObject({ subject: 'OrphanService', file: 'src/services/UserService.ts', line: 31 });
  });
});

describe('route conditions (pass and fail with subject, file, line)', () => {
  test('haveMiddleware, beProtected, declareAccess, validateBody, beUnique, havePathMatching, satisfy', () => {
    expect(() => cleanApp.routes().path('/admin/**').should().haveMiddleware(AuthMiddleware).verify()).not.toThrow();
    expect(() => cleanApp.routes().path('/admin/**').should().haveMiddleware('AuthMiddleware').verify()).not.toThrow();
    expect(() => cleanApp.routes().path('/admin/**').should().beProtected().verify()).not.toThrow();
    expect(() => cleanApp.routes().should().declareAccess().verify()).not.toThrow();
    expect(() => cleanApp.routes().method('POST').should().validateBody().verify()).not.toThrow();
    expect(() => cleanApp.routes().should().beUnique().verify()).not.toThrow();
    expect(() =>
      cleanApp
        .routes()
        .of(cleanApp.controllers().named('AdminController'))
        .should()
        .havePathMatching('/admin/**')
        .verify(),
    ).not.toThrow();
    expect(() =>
      cleanApp
        .routes()
        .should()
        .satisfy('starts with /', (r) => r.path.startsWith('/'))
        .verify(),
    ).not.toThrow();

    const mwFail = badApp.routes().path('/admin/users').should().haveMiddleware('AuthMiddleware').check();

    expect(mwFail).toHaveLength(1);
    expect(mwFail[0]).toMatchObject({ file: 'src/controllers/UserController.ts', line: 24 });
    expect(mwFail[0].subject).toContain('POST /admin/users');

    const protFail = badApp.routes().path('/admin/users').should().beProtected().check();

    expect(protFail).toHaveLength(1);
    expect(protFail[0]).toMatchObject({ file: 'src/controllers/UserController.ts', line: 24 });

    const accessFail = badApp.routes().path('/admin/users').should().declareAccess().check();

    expect(accessFail).toHaveLength(1);
    expect(accessFail[0]).toMatchObject({ file: 'src/controllers/UserController.ts', line: 24 });

    const bodyFail = badApp.routes().method('POST').should().validateBody().check();

    expect(bodyFail).toHaveLength(1);
    expect(bodyFail[0]).toMatchObject({ file: 'src/controllers/UserController.ts', line: 24 });
    expect(bodyFail[0].subject).toContain('UserController.create');

    const uniqueFail = badApp.routes().should().beUnique().check();

    expect(uniqueFail).toHaveLength(1);
    expect(uniqueFail[0].file).toBe('src/controllers/UserController.ts');
    expect(uniqueFail[0].line).toBe(19);
    expect(uniqueFail[0].subject).toContain('GET /admin/users/:userId');

    const pathFail = badApp.routes().method('POST').should().havePathMatching('/api/**').check();

    expect(pathFail).toHaveLength(1);
    expect(pathFail[0]).toMatchObject({ file: 'src/controllers/UserController.ts', line: 24 });

    const satFail = badApp
      .routes()
      .method('POST')
      .should()
      .satisfy('has validator', (r) => r.validator !== null)
      .check();

    expect(satFail).toHaveLength(1);
    expect(satFail[0]).toMatchObject({ file: 'src/controllers/UserController.ts', line: 24 });
  });
});

describe('file and method conditions (pass and fail with subject, file, line)', () => {
  test('file dependOn, onlyDependOn, importPackage, beFreeOfCycles, reference, constructComponents, haveAtMostLines, satisfy', () => {
    expect(() =>
      cleanApp
        .files()
        .inFolder('src/repositories/**')
        .shouldNot()
        .dependOn(cleanApp.files().inFolder('src/controllers/**'))
        .verify(),
    ).not.toThrow();
    expect(() =>
      cleanApp
        .files()
        .inFolder('src/repositories/**')
        .should()
        .onlyDependOn(cleanApp.files().inFolder('src/repositories/**'))
        .verify(),
    ).not.toThrow();
    expect(() => cleanApp.files().shouldNot().importPackage('node:child_process').verify()).not.toThrow();
    expect(() => cleanApp.files().should().beFreeOfCycles().verify()).not.toThrow();
    expect(() =>
      cleanApp
        .files()
        .except(cleanApp.files().inFolder('src/config/**'))
        .except(cleanApp.files().named('index.ts'))
        .shouldNot()
        .reference('process.env')
        .verify(),
    ).not.toThrow();
    expect(() => cleanApp.files().shouldNot().constructComponents().verify()).not.toThrow();
    expect(() => cleanApp.files().should().haveAtMostLines(200).verify()).not.toThrow();
    expect(() =>
      cleanApp
        .files()
        .should()
        .satisfy('has path', (f) => f.path.length > 0)
        .verify(),
    ).not.toThrow();

    const depFail = badApp
      .files()
      .inFolder('src/controllers/**')
      .shouldNot()
      .dependOn(badApp.files().inFolder('src/repositories/**'))
      .check();

    expect(depFail.length).toBeGreaterThanOrEqual(1);
    expect(depFail[0].subject).toBe('src/controllers/UserController.ts');
    expect(depFail[0].file).toBe('src/controllers/UserController.ts');
    expect(depFail[0].line).toBe(4);

    const onlyFail = badApp
      .files()
      .inFolder('src/controllers/**')
      .should()
      .onlyDependOn(badApp.files().inFolder('src/services/**'))
      .check();

    expect(onlyFail.length).toBeGreaterThanOrEqual(1);
    expect(onlyFail[0].subject).toBe('src/controllers/UserController.ts');
    expect(onlyFail[0].file).toBe('src/controllers/UserController.ts');
    expect(onlyFail[0].line).toBeGreaterThan(0);

    const pkgFail = badApp.files().inFolder('src/services/**').shouldNot().importPackage('node:child_process').check();

    expect(pkgFail).toHaveLength(1);
    expect(pkgFail[0]).toMatchObject({
      subject: 'src/services/UserService.ts',
      file: 'src/services/UserService.ts',
      line: 1,
    });

    const cycleFail = badApp.files().should().beFreeOfCycles().check();

    expect(cycleFail).toHaveLength(1);
    expect(cycleFail[0].subject).toBe('src/services/FileCycleA.ts');
    expect(cycleFail[0].file).toBe('src/services/FileCycleA.ts');
    expect(cycleFail[0].line).toBe(2);
    expect(cycleFail[0].message).toContain(
      'src/services/FileCycleA.ts → src/services/FileCycleB.ts → src/services/FileCycleA.ts',
    );

    const refFail = badApp.files().inFolder('src/services/**').shouldNot().reference('process.env').check();

    expect(refFail).toHaveLength(1);
    expect(refFail[0]).toMatchObject({
      subject: 'src/services/UserService.ts',
      file: 'src/services/UserService.ts',
      line: 23,
    });

    const constructFail = badApp.files().shouldNot().constructComponents().check();

    expect(constructFail).toHaveLength(1);
    expect(constructFail[0]).toMatchObject({
      subject: 'src/controllers/UserController.ts',
      file: 'src/controllers/UserController.ts',
      line: 20,
    });

    const linesFail = badApp.files().named('UserService.ts').should().haveAtMostLines(10).check();

    expect(linesFail).toHaveLength(1);
    expect(linesFail[0].subject).toBe('src/services/UserService.ts');
    expect(linesFail[0].file).toBe('src/services/UserService.ts');
    expect(linesFail[0].line).toBeGreaterThan(10);

    const satFail = badApp
      .files()
      .named('UserService.ts')
      .should()
      .satisfy('small', (f) => f.lines < 5)
      .check();

    expect(satFail).toHaveLength(1);
    expect(satFail[0]).toMatchObject({
      subject: 'src/services/UserService.ts',
      file: 'src/services/UserService.ts',
      line: 1,
    });
  });

  test('method beDeclaredIn, haveNameMatching, and satisfy', () => {
    expect(() =>
      cleanApp.methods().withMetadata(TX_RECORD_KEY).should().beDeclaredIn(cleanApp.services()).verify(),
    ).not.toThrow();
    expect(() =>
      cleanApp.methods().withMetadata(AUDIT_MAP_KEY).should().haveNameMatching('list*').verify(),
    ).not.toThrow();
    expect(() =>
      cleanApp
        .methods()
        .withMetadata(TX_RECORD_KEY)
        .should()
        .satisfy('is audited too', (m) => m.metadata(AUDIT_MAP_KEY) === 'audited')
        .verify(),
    ).not.toThrow();

    const declFail = badApp.methods().withMetadata(TX_KEY).should().beDeclaredIn(badApp.services()).check();

    expect(declFail).toHaveLength(1);
    expect(declFail[0]).toMatchObject({
      subject: 'UserController.getById',
      file: 'src/controllers/UserController.ts',
      line: 14,
    });

    const nameFail = badApp.methods().withMetadata(TX_KEY).should().haveNameMatching(/^run/).check();

    expect(nameFail).toHaveLength(1);
    expect(nameFail[0]).toMatchObject({
      subject: 'UserController.getById',
      file: 'src/controllers/UserController.ts',
      line: 14,
    });

    const satFail = badApp
      .methods()
      .withMetadata(TX_KEY)
      .should()
      .satisfy('named ok', (m) => m.name === 'ok')
      .check();

    expect(satFail).toHaveLength(1);
    expect(satFail[0]).toMatchObject({
      subject: 'UserController.getById',
      file: 'src/controllers/UserController.ts',
      line: 14,
    });
  });
});

describe('false-clean guards, ignoring, as, and project.verify', () => {
  test('empty selection fails unless allowEmpty() is called', () => {
    const rule = cleanApp.websockets().should().beExported();

    expect(() => rule.verify()).toThrow(ArchRuleError);
    expect(rule.check()[0].subject).toBe('<empty selection>');
    expect(() => rule.allowEmpty().verify()).not.toThrow();
  });

  test('unknown tag throws listing known tags', () => {
    expect(() => cleanApp.components().tagged('does-not-exist')).toThrow(/Unknown tag 'does-not-exist'.*Known tags:/);
  });

  test('ignoring suppresses matched violations and fails on unmatched entries', () => {
    const baseRule = badApp.controllers().shouldNot().dependOn(badApp.repositories());

    expect(() => baseRule.ignoring('UserController', 'legacy migration').verify()).not.toThrow();

    const stale = baseRule.ignoring('NonExistentController', 'forgotten').check();

    expect(stale.some((v) => v.message.includes('unmatched ignoring'))).toBe(true);
    expect(() =>
      cleanApp.controllers().shouldNot().dependOn(cleanApp.repositories()).ignoring('UserController', 'stale').verify(),
    ).toThrow(/unmatched ignoring/);
  });

  test('project.verify runs all rules and throws one aggregated error', () => {
    const r1 = badApp.controllers().shouldNot().dependOn(badApp.repositories()).as('no ctrl->repo');
    const r2 = badApp.components().should().beExported().as('all exported');

    let caught: ArchRuleError | null = null;

    try {
      badApp.verify([r1, r2]);
    } catch (error) {
      expect(error).toBeInstanceOf(ArchRuleError);
      caught = error as ArchRuleError;
    }

    expect(caught).not.toBeNull();
    expect(caught!.violations).toHaveLength(2);
    expect(caught!.message).toContain('no ctrl->repo');
    expect(caught!.message).toContain('all exported');
    expect(caught!.message).toContain('2 violations across 2 rules');
  });
});
