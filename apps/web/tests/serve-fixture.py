"""Disposable local browser QA backend; never opens an existing activity database."""
import hashlib
import json
import os
import secrets
import subprocess
import sys
import tempfile
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.etree.ElementTree import Element, SubElement, tostring

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
import uvicorn
from backend.app.geography import import_osm_xml
from backend.app.main import create_app
from backend.app.uploads import process_upload
from backend.app.coverage import process_source_dataset
from backend.app.corrections import process_private_object_cleanup
from backend.app.worker import run_once
from backend.app.account_deletion_journal import initialize_ledger
from backend.app.account_data import process_account_deletion_cleanup
from backend.app.storage import LocalObjectStore
from backend.tests.test_fit import fit_fixture, semicircles

ADMIN_URL = os.environ['POSTGIS_ADMIN_DATABASE_URL']
database = 'city_runner_test_' + uuid.uuid4().hex[:12]
url = make_url(ADMIN_URL).set(database=database).render_as_string(hide_password=False)
admin = create_engine(ADMIN_URL, isolation_level='AUTOCOMMIT')
engine = None
created = False
stop = threading.Event()
worker = None
fixtures = Path(__file__).parent / '.fixtures'
fixtures.mkdir(exist_ok=True)

def geography(*, city_name='Demo City', relation_id=900, longitude_offset=0.):
    root = Element('osm', version='0.6', generator='city-runner-synthetic-web-test')
    boundaries = {1: (3.71, 51.04), 2: (3.74, 51.04), 3: (3.74, 51.065), 4: (3.71, 51.065)}
    for identifier, (lon, lat) in boundaries.items():
        SubElement(root, 'node', id=str(identifier), lon=str(lon + longitude_offset), lat=str(lat))
    for index, name in enumerate(['Maple Lane', 'Canal Road', 'Garden Way', 'Orchard Street', 'Birch Avenue', 'River Walk', 'Park Lane', 'Willow Road']):
        way = SubElement(root, 'way', id=str(20 + index))
        for offset in range(5):
            identifier = 1000 + index * 10 + offset
            SubElement(root, 'node', id=str(identifier), lon=str(3.716 + longitude_offset + offset * .004), lat=str(51.044 + index * .002))
            SubElement(way, 'nd', ref=str(identifier))
        SubElement(way, 'tag', k='highway', v='residential')
        SubElement(way, 'tag', k='name', v=name)
    for identifier, refs in [(10, [1, 2]), (11, [2, 3]), (12, [3, 4]), (13, [4, 1])]:
        way = SubElement(root, 'way', id=str(identifier))
        for ref in refs: SubElement(way, 'nd', ref=str(ref))
    relation = SubElement(root, 'relation', id=str(relation_id))
    for identifier in [10, 11, 12, 13]: SubElement(relation, 'member', type='way', ref=str(identifier), role='outer')
    for key, value in {'type': 'boundary', 'boundary': 'administrative', 'admin_level': '8', 'name': city_name}.items(): SubElement(relation, 'tag', k=key, v=value)
    return tostring(root)

def gpx(name, rows):
    segments = ''.join('<trkseg>' + ''.join(f'<trkpt lat="{51.044 + row * .002}" lon="{3.716 + offset * .004}"><time>2026-10-06T06:{row:02}:{offset:02}Z</time></trkpt>' for offset in range(5)) + '</trkseg>' for row in rows)
    return f'<gpx version="1.1"><trk><name>{name}</name><type>running</type>{segments}</trk></gpx>'.encode()

try:
    with admin.connect() as db: db.exec_driver_sql(f'CREATE DATABASE "{database}"')
    created = True
    os.environ['DATABASE_URL'] = url
    with tempfile.TemporaryDirectory(prefix='city-runner-web-test-') as temporary:
        os.environ['UPLOAD_STORAGE_DIR'] = temporary + '/sources'
        os.environ['MAP_IMPORT_STORAGE_ROOT'] = temporary + '/map-imports'
        os.environ['ACCOUNT_DELETION_LEDGER'] = temporary + '/account-deletions.jsonl'
        initialize_ledger()
        config = Config(str(ROOT / 'backend/alembic.ini'))
        config.set_main_option('sqlalchemy.url', url.replace('%', '%%'))
        command.upgrade(config, 'head')
        engine = create_engine(url, pool_pre_ping=True)
        with engine.begin() as db:
            for account in ['alice', 'bob', 'carol', 'discovery', 'impact', 'filters', 'usability', 'view-other', 'account-export', 'account-delete', 'account-replacement', 'account-race', 'sync', 'sync-failure', 'sync-race', 'stats', 'stats-backfill', 'recordings', 'recording-race', 'history-zip', 'history-folder', 'history-race', 'history-replacement', 'regions', 'region-race', 'region-replacement', 'provisioning', 'provisioning-other', 'provisioning-retry', 'following-real', 'following-failures', 'following-foreground', 'following-edit']:
                db.execute(text('INSERT INTO accounts(id) VALUES (:id)'), {'id': 'web-test-' + account})
                db.execute(text('INSERT INTO sessions(token_digest,account_id,expires_at) VALUES (:digest,:id,:expires)'), {
                    'digest': hashlib.sha256(('web-synthetic-' + account).encode()).hexdigest(), 'id': 'web-test-' + account,
                    'expires': datetime.now(timezone.utc) + timedelta(hours=4)})
        osm = Path(temporary) / 'synthetic.osm'; osm.write_bytes(geography())
        if os.environ.get('WEB_PREVIEW_GENT_OSM'):
            from gent_fixtures import prepare_gent
            prepare_gent(engine, os.environ['WEB_PREVIEW_GENT_OSM'], fixtures)
        elif os.environ.get('WEB_PREVIEW_EMPTY') != '1':
            import_osm_xml(engine, osm, region='Demo Region', city_relation_ids=[900], source_timestamp='2026-10-06T00:00:00Z',
                coverage_mode='complete', coverage_evidence='Synthetic browser QA only')
        def synthetic_route(points):
            return {'code': 'Ok', 'waypoints': [{'location': point, 'distance': 0} for point in points],
                'routes': [{'geometry': {'type': 'LineString', 'coordinates': points}, 'distance': 1234.5, 'duration': 900}]}
        app = create_app(engine, routing_provider=synthetic_route if os.environ.get('WEB_TEST_ROUTING') == '1' else None)
        provisioning = {'fail_retry': True, 'requests': []}
        provisioning_release = threading.Event()
        class SyntheticCityProvider:
            def fetch_world_catalog(self):
                provisioning['requests'].append(['world'])
                return {'regions': [{'country_code': 'BE', 'geometry': {'type': 'Polygon',
                    'coordinates': [[[2.,49.],[6.,49.],[6.,53.],[2.,53.],[2.,49.]]]}}]}
            def fetch_country_catalog(self, country, levels):
                provisioning['requests'].append(['country', country, levels])
                return {'source_timestamp': '2026-10-13T00:00:00Z', 'cities': [
                    {'relation_id': 900, 'name': 'Demo City', 'bounds': [3.71,51.04,3.74,51.065]},
                    {'relation_id': 903, 'name': 'Antwerp', 'bounds': [4.51,51.04,4.54,51.065]},
                    {'relation_id': 904, 'name': 'Retry City', 'bounds': [4.91,51.04,4.94,51.065]}]}
            def fetch_city_extract(self, relation_id):
                from backend.app.city_geography_provider import CityGeographyError
                provisioning['requests'].append(['city', relation_id])
                if relation_id == 903 and not provisioning_release.wait(60):
                    raise CityGeographyError('city_provider_unavailable')
                if relation_id == 904 and provisioning['fail_retry']:
                    # Rehearse the final failed attempt without a minute of backoff.
                    with engine.begin() as db:
                        db.execute(text("UPDATE city_public_tasks SET attempts=5 WHERE relation_id=904 AND status='running'"))
                    raise CityGeographyError('city_provider_unavailable')
                return {'source_timestamp': '2026-10-13T00:00:00Z', 'xml': geography(
                    city_name='Antwerp' if relation_id == 903 else 'Retry City',
                    relation_id=relation_id, longitude_offset=.8 if relation_id == 903 else 1.2)}
        @app.post('/__test__/provisioning/enable', include_in_schema=False)
        def fixture_enable_provisioning():
            import backend.app.city_geography_provider as provider_module
            provider_module.get_city_geography_provider = lambda country_code=None: SyntheticCityProvider()
            os.environ['CITY_GEOGRAPHY_PROVIDER'] = 'overpass'
            return {'enabled': True}
        @app.post('/__test__/provisioning/release', include_in_schema=False)
        def fixture_release_provisioning():
            provisioning_release.set()
            return {'released': True}
        @app.post('/__test__/provisioning/allow-retry', include_in_schema=False)
        def fixture_allow_provisioning_retry():
            provisioning['fail_retry'] = False
            return {'released': True}
        @app.get('/__test__/provisioning/requests', include_in_schema=False)
        def fixture_provisioning_requests():
            return {'requests': provisioning['requests']}
        @app.post('/__test__/regions/create', include_in_schema=False)
        def fixture_add_region():
            from backend.app.map_imports import submit_osm_import
            extract = Path(temporary) / 'additional-region.osm'
            extract.write_bytes(geography(city_name='Additional City', relation_id=901, longitude_offset=.4))
            return submit_osm_import(engine, extract, region='Z Added Region', city_relation_ids=[901],
                source_timestamp='2026-10-13T00:00:00Z', coverage_mode='complete',
                coverage_evidence='Synthetic additional-region browser QA only')
        @app.get('/__test__/regions/tasks/{task_id}', include_in_schema=False)
        def fixture_region_task(task_id: int):
            from backend.app.map_imports import get_map_task
            return get_map_task(engine, task_id)
        @app.post('/__test__/regions/catalog', include_in_schema=False)
        def fixture_region_catalog():
            extract = Path(temporary) / 'catalog-region.osm'
            extract.write_bytes(geography(city_name='Catalog City', relation_id=902, longitude_offset=.1))
            return [import_osm_xml(engine, extract, region=f'ZZ Catalog {index:02}', city_relation_ids=[902],
                source_timestamp='2026-10-13T00:00:00Z', coverage_mode='complete',
                coverage_evidence='Synthetic catalog pagination QA only') for index in range(21)]
        @app.post('/__test__/regions/cleanup', include_in_schema=False)
        def fixture_region_cleanup():
            with engine.begin() as db:
                db.execute(text("DELETE FROM map_datasets WHERE region='Z Added Region' OR region LIKE 'ZZ Catalog %'"))
            return {'cleaned': True}
        @app.post('/__test__/statistics/legacy/{activity_id}', include_in_schema=False)
        def fixture_legacy_statistics(activity_id: int):
            with engine.begin() as db:
                changed = db.execute(text("""UPDATE activities SET distance_m=NULL,duration_s=NULL,
                    pace_s_per_km=NULL,statistics_version=0
                    WHERE id=:id AND user_id='web-test-stats-backfill'"""), {'id': activity_id})
            return {'changed': changed.rowcount}
        @app.post('/__test__/statistics/backfill', include_in_schema=False)
        def fixture_statistics_backfill():
            completed = subprocess.run([sys.executable, str(ROOT / 'scripts/dev/activity-stats-backfill.py'),
                '--account-id', 'web-test-stats-backfill', '--max-activities', '10'],
                check=True, capture_output=True, text=True, timeout=15)
            return json.loads(completed.stdout)
        @app.post('/__test__/sync/fail-coverage/{source_id}', include_in_schema=False)
        def fixture_coverage_failure(source_id: int):
            # Only synthetic sync-test accounts can be changed by this fixture hook.
            with engine.begin() as db:
                source = db.execute(text("""SELECT account_id,revision FROM activity_sources
                    WHERE id=:id AND account_id='web-test-sync-failure' AND status='succeeded'"""), {'id': source_id}).first()
                if source is None: return {'status': 'missing'}
                jobs = db.execute(text("""SELECT run.job_id FROM coverage_source_runs run
                    JOIN map_datasets dataset ON dataset.id=run.dataset_id
                    WHERE run.account_id=:account AND run.source_id=:source
                      AND run.source_revision=:revision AND dataset.status='active'
                    ORDER BY run.job_id"""), {'account': source.account_id, 'source': source_id, 'revision': source.revision}).scalars().all()
                for job_id in jobs:
                    db.execute(text("""UPDATE jobs SET status='failed',lease_token=NULL,leased_until=NULL,
                        last_error='coverage_processing_failed',updated_at=clock_timestamp()
                        WHERE account_id=:account AND id=:id"""), {'account': source.account_id, 'id': job_id})
                    db.execute(text("""UPDATE coverage_source_runs SET status='failed',
                        last_error='coverage_processing_failed',updated_at=clock_timestamp()
                        WHERE account_id=:account AND job_id=:id"""), {'account': source.account_id, 'id': job_id})
                db.execute(text('UPDATE activities SET processed=false WHERE user_id=:account AND id=(SELECT activity_id FROM activity_sources WHERE id=:source)'), {'account': source.account_id, 'source': source_id})
            return {'status': 'failed' if jobs else 'missing'}
        @app.get('/__test__/account-deletions/{deletion_id}', include_in_schema=False)
        def fixture_deletion_state(deletion_id: str):
            with engine.connect() as db:
                deletion = db.execute(text('SELECT account_id,status FROM account_deletions WHERE id=:id'), {'id': deletion_id}).first()
                if deletion is None or not deletion.account_id.startswith('web-test-'):
                    return {'status': 'missing', 'originals_present': False}
                entries = db.execute(text('SELECT object_key,status FROM account_deletion_outbox WHERE deletion_id=:id'), {'id': deletion_id}).all()
            store = LocalObjectStore()
            originals_present = False
            for object_key, _ in entries:
                try: store.read(object_key, owner_id=deletion.account_id); originals_present = True
                except OSError: pass
            return {'status': deletion.status, 'outbox_statuses': [row.status for row in entries], 'originals_present': originals_present}
        if os.environ.get('WEB_TEST_LOGIN') == '1':
            @app.post('/api/dev/session', include_in_schema=False)
            def development_session():
                token = secrets.token_urlsafe(32)
                with engine.begin() as db:
                    db.execute(text('INSERT INTO sessions(token_digest,account_id,expires_at) VALUES (:digest,:id,:expires)'), {
                        'digest': hashlib.sha256(token.encode()).hexdigest(), 'id': 'web-test-alice',
                        'expires': datetime.now(timezone.utc) + timedelta(hours=4)})
                return {'session_token': token}
        handlers = {'process_upload': lambda job: process_upload(engine, job), 'match_coverage': lambda job: process_source_dataset(engine, job),
            'delete_private_object': lambda job: process_private_object_cleanup(job)}
        with TestClient(app) as client:
            seeds = [] if os.environ.get('WEB_PREVIEW_EMPTY') == '1' else [('Morning loop [synthetic]', [0, 1]), ('A little further [synthetic]', [3, 4]), ('Evening stroll [synthetic]', [6])]
            for name, rows in seeds:
                response = client.post('/api/uploads', headers={'Authorization': 'Bearer web-synthetic-alice'}, files={'file': ('seed.gpx', gpx(name, rows), 'application/gpx+xml')})
                response.raise_for_status()
            while run_once(engine, handlers): pass
        (fixtures / 'browser.gpx').write_bytes(gpx('Browser GPX [synthetic]', [2]))
        (fixtures / 'browser.fit').write_bytes(fit_fixture(records=[(1167609600 + offset, semicircles(51.044 + 5 * .002), semicircles(3.716 + offset * .004)) for offset in range(5)]))
        from backend.app.fit import FIT_EPOCH
        stats_start = int((datetime(2026, 10, 7, 8, tzinfo=timezone.utc) - FIT_EPOCH).total_seconds())
        (fixtures / 'statistics.fit').write_bytes(fit_fixture(records=[
            (stats_start, semicircles(51.044), semicircles(3.716)),
            (stats_start + 60, semicircles(51.044), semicircles(3.717)),
            (stats_start + 600, semicircles(51.056), semicircles(3.730)),
            (stats_start + 660, semicircles(51.056), semicircles(3.731)),
        ], events=[(2, stats_start + 60, 1), (2, stats_start + 600, 0)]))
        valid_fit = (fixtures / 'browser.fit').read_bytes()
        (fixtures / 'corrupt.fit').write_bytes(valid_fit[:-1] + bytes([valid_fit[-1] ^ 1]))
        from backend.app.fit import parse_fit
        equivalent_fit = fit_fixture(records=[
            (stats_start + offset * 60, semicircles(51.044), semicircles(3.716 + offset * .004))
            for offset in range(5)
        ], events=[(2, stats_start + 60, 1), (3, stats_start + 180, 0)])
        recording = parse_fit(equivalent_fit)
        segments = ''.join('<trkseg>' + ''.join(
            f'<trkpt lon="{lon!r}" lat="{lat!r}"><time>{timestamp}</time></trkpt>'
            for (lon, lat), timestamp in zip(points, timestamps)) + '</trkseg>'
            for points, timestamps in zip(recording.tracks, recording.timestamps))
        (fixtures / 'equivalent.gpx').write_bytes(
            f'<gpx version="1.1"><trk><name>Equivalent recording [synthetic]</name><type>running</type>{segments}</trk></gpx>'.encode())
        (fixtures / 'equivalent.fit').write_bytes(equivalent_fit)
        def work():
            while not stop.is_set():
                cleaned = process_account_deletion_cleanup(engine)
                if not cleaned and not run_once(engine, handlers):
                    from backend.app.map_imports import process_map_task_step
                    from backend.app.city_provisioning import process_city_provisioning_step
                    if not process_map_task_step(engine) and not process_city_provisioning_step(engine): stop.wait(.15)
        worker = threading.Thread(target=work, daemon=True); worker.start()
        try:
            uvicorn.run(app, host='127.0.0.1', port=int(os.environ.get('WEB_TEST_API_PORT', '8003')), log_level='warning')
        finally:
            stop.set()
            provisioning_release.set()
            worker.join(timeout=5)
finally:
    stop.set()
    if worker: worker.join(timeout=5)
    if engine: engine.dispose()
    if created:
        with admin.connect() as db:
            db.execute(text('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=:name AND pid<>pg_backend_pid()'), {'name': database})
            db.exec_driver_sql(f'DROP DATABASE "{database}"')
    admin.dispose()
