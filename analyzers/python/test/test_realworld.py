"""Cases found by mapping real repositories (requests, httpx, Flask, microblog, the FastAPI template, djangoproject.com,
Celery, Saleor), each in the smallest form that shows it."""
from __future__ import annotations

import unittest

from helpers import Workspace


def tags(result, name):
    return result.node(name).get("tags", [])


class RealWorldTest(unittest.TestCase):
    def test_an_example_folder_named_like_a_package_does_not_hide_it(self):
        # Celery's examples/pydantic/ is a package; inside it, `from pydantic import BaseModel` is the real pydantic.
        with Workspace({
            "pyproject.toml": '[project]\nname = "lib"\n',
            "requirements/extras/pydantic.txt": "pydantic>=2\n",
            "lib/__init__.py": "def helper(): pass\n",
            "examples/pydantic/__init__.py": "",
            "examples/pydantic/tasks.py": "from pydantic import BaseModel\n\n\nclass ArgModel(BaseModel):\n    value: int\n",
        }) as ws:
            result = ws.analyze()
            self.assertIn("dto", tags(result, "examples/pydantic/tasks.py#ArgModel"))
            self.assertTrue(result.has("py:project:lib", "packageReference", "py:pypi:pydantic"))  # declared in requirements/extras/

    def test_pytest_testpaths_are_test_code(self):
        # Celery keeps its tests in t/, which pyproject's [tool.pytest.ini_options] names. The folder holds tests
        # and a few helpers without a test name: all of it is test code.
        with Workspace({
            "pyproject.toml": '[project]\nname = "p"\n[tool.pytest.ini_options]\ntestpaths = ["t/unit"]\n',
            "p/core.py": "def f(): pass\n",
            "t/__init__.py": "",
            "t/unit/__init__.py": "",
            "t/unit/conftest.py": "import pytest\n",
            "t/unit/app.py": "from p.core import f\n\ndef check(): f()\n",
            "t/unit/test_core.py": "from t.unit.app import check\n\ndef test_core(): check()\n",
            "t/unit/test_more.py": "def test_more(): pass\n",
            "t/unit/worker/test_loops.py": "def test_loops(): pass\n",
        }) as ws:
            result = ws.analyze()
            for file in ("t/unit/app.py", "t/unit/test_core.py", "t/unit/worker/test_loops.py"):
                self.assertIn("test", tags(result, file))
            self.assertNotIn("test", tags(result, "p/core.py"))

    def test_pytest_testpaths_that_name_the_package_do_not_make_it_test_code(self):
        # scikit-learn: `testpaths = sklearn`, because the doctests and the tests/ folders are inside the package.
        files = {
            "pyproject.toml": '[project]\nname = "scikit-learn"\n[tool.pytest.ini_options]\naddopts = "--doctest-modules"\ntestpaths = ["sklearn"]\n',
            "sklearn/__init__.py": "from sklearn.base import BaseEstimator\n",
            "sklearn/conftest.py": "import pytest\n",
            "sklearn/base.py": "class BaseEstimator:\n    def fit(self): return self\n",
            "sklearn/linear_model/__init__.py": "from sklearn.linear_model._ridge import Ridge\n",
            "sklearn/linear_model/_ridge.py": "from sklearn.base import BaseEstimator\n\n\nclass Ridge(BaseEstimator):\n    pass\n",
            "sklearn/linear_model/tests/__init__.py": "",
            "sklearn/linear_model/tests/test_ridge.py": "from sklearn.linear_model import Ridge\n\ndef test_fit():\n    Ridge().fit()\n",
            "sklearn/utils/estimator_checks.py": "def check_estimator(e): e.fit()\n",
        }
        with Workspace(files) as ws:
            result = ws.analyze()
            for code in ("sklearn/base.py", "sklearn/base.py#BaseEstimator", "sklearn/linear_model/_ridge.py#Ridge", "sklearn/utils/estimator_checks.py"):
                self.assertNotIn("test", tags(result, code), code)
            for test in ("sklearn/linear_model/tests/test_ridge.py", "sklearn/conftest.py"):
                self.assertIn("test", tags(result, test), test)
            self.assertNotIn("test-project", tags(result, "py:project:scikit-learn"))

            # Without tests the library is still there.
            without = ws.analyze(includeTests=False)
            self.assertIsNotNone(without.find("sklearn/linear_model/_ridge.py#Ridge"))
            self.assertIsNone(without.find("sklearn/linear_model/tests/test_ridge.py"))
            self.assertIn("3 test file(s) were left out.", without.warnings)  # the test, its __init__.py, conftest.py

    def test_what_makes_a_testpaths_folder_a_test_folder(self):
        def code_in(config: dict[str, str], files: list[str], name: str = "service") -> list[str]:
            """The files that are not test code."""
            project = {"pyproject.toml": f'[project]\nname = "{name}"\n'}
            with Workspace({**project, **config, **{f: "VALUE = 1\n" for f in files}}) as ws:
                result = ws.analyze()
                return [f for f in files if "test" not in tags(result, f)]

        def ini(testpaths: str, more: str = "") -> dict[str, str]:
            return {"pytest.ini": f"[pytest]\ntestpaths = {testpaths}\n{more}"}

        # Tests beside the code, one per module: the folder is the code.
        self.assertEqual(code_in(ini("app"), ["app/a.py", "app/a_test.py", "app/b.py", "app/b_test.py"]), ["app/a.py", "app/b.py"])
        # A docs folder named for its doctests, with a conftest.py.
        self.assertEqual(code_in(ini("docs tests"), ["docs/conf.py", "docs/conftest.py", "docs/examples/quickstart.py", "tests/helpers.py"]), ["docs/conf.py", "docs/examples/quickstart.py"])
        # A folder of tests under another name; ./ and a trailing / are how people write it.
        self.assertEqual(code_in(ini("./checks/"), ["checks/test_a.py", "checks/test_b.py", "checks/support.py", "lib.py"]), ["lib.py"])
        # The project's own names for test files (python_files).
        files = ["suite/check_a.py", "suite/check_b.py", "suite/support.py"]
        self.assertEqual(code_in(ini("suite", "python_files = check_*.py\n"), files), [])
        self.assertEqual(code_in(ini("suite"), files), files)
        self.assertEqual(code_in({"setup.cfg": "[tool:pytest]\ntestpaths = suite\npython_files = check_*.py\n"}, files), [])
        # Never the folder named like the project, nor a source root, whatever is in them.
        files = ["tools/test_a.py", "tools/test_b.py", "tools/run.py"]
        self.assertEqual(code_in(ini("tools"), files, name="tools"), ["tools/run.py"])
        self.assertEqual(code_in(ini("tools"), files), [])
        files = ["src/test_a.py", "src/test_b.py", "src/run.py"]
        self.assertEqual(code_in(ini("src"), files), ["src/run.py"])

    def test_configuration_names_what_the_tool_loads(self):
        # Sphinx's extensions, a Celery config module: loaded by name, so used, and entry points.
        with Workspace({
            "docs/conf.py": "extensions = ['sphinx.ext.autodoc', 'ext.links']\n",
            "ext/__init__.py": "",
            "ext/links.py": "def setup(app): pass\n",
            "celeryconfig.py": "broker_url = 'redis://'\n",
        }) as ws:
            result = ws.analyze()
            self.assertIn("config", tags(result, "celeryconfig.py"))
            self.assertTrue(result.has("docs/conf.py#extensions", "uses", "ext/links.py"))
            self.assertIn("entrypoint", tags(result, "ext/links.py"))

    def test_a_module_nothing_imports_that_runs_code_is_a_script(self):
        # Celery's examples/eventlet/bulk_task_producer.py; a package's __init__.py runs on import, it is no script.
        with Workspace({
            "pkg/__init__.py": "import logging\nlogging.basicConfig()\n",
            "pkg/run.py": "from pkg import util\nutil.main()\n",
            "pkg/util.py": "def main(): pass\n",
            "pkg/quiet.py": "LIMIT = 3\n",
        }) as ws:
            result = ws.analyze()
            self.assertIn("entrypoint", tags(result, "pkg/run.py"))
            self.assertNotIn("entrypoint", tags(result, "pkg/__init__.py"))
            self.assertNotIn("entrypoint", tags(result, "pkg/util.py"))  # imported
            self.assertNotIn("entrypoint", tags(result, "pkg/quiet.py"))  # runs nothing

    def test_private_members_code_may_reach_without_types_are_maybe_used(self):
        # Celery: self.tasks._freeze() on an untyped value; AsynPool._setup_queues, a hook billiard's Pool calls.
        with Workspace({
            "m.py": '''
                import threading
                from billiard.pool import Pool


                class Group:
                    def _freeze(self):
                        pass

                    def _dead(self):
                        pass


                def run(tasks):
                    tasks._freeze()
                    getattr(tasks, "_named")()


                class AsynPool(Pool):
                    def _setup_queues(self):
                        pass


                class Worker(threading.Thread):
                    def _helper(self):
                        pass


                class Plain:
                    def _named(self):
                        pass
            ''',
        }) as ws:
            result = ws.analyze()
            for name in ("m.py#Group._freeze", "m.py#AsynPool._setup_queues", "m.py#Worker._helper", "m.py#Plain._named"):
                self.assertIn("maybe-used", tags(result, name), name)
            self.assertNotIn("maybe-used", tags(result, "m.py#Group._dead"))

    def test_test_parameters_are_what_their_fixtures_return(self):
        # Flask's tests: app and client are fixtures.
        with Workspace({
            "app.py": "class App:\n    def test_client(self) -> 'Client':\n        return Client()\n\n\nclass Client:\n    def get(self, url): ...\n",
            "tests/conftest.py": "import pytest\nfrom app import App\n\n\n@pytest.fixture\ndef app():\n    yield App()\n\n\n@pytest.fixture\ndef client(app):\n    return app.test_client()\n",
            "tests/test_app.py": "def test_index(client, app):\n    client.get('/')\n    app.test_client()\n",
        }) as ws:
            result = ws.analyze()
            self.assertTrue(result.has("tests/test_app.py#test_index", "calls", "app.py#Client.get"))
            self.assertTrue(result.has("tests/test_app.py#test_index", "calls", "app.py#App.test_client"))

    def test_sqlalchemy_2_select_gives_its_model(self):
        # microblog: db.session.scalar(sa.select(User).where(…)).check_password(…)
        with Workspace({
            "app/__init__.py": "from flask_sqlalchemy import SQLAlchemy\n\ndb = SQLAlchemy()\n",
            "app/models.py": "from app import db\n\n\nclass User(db.Model):\n    def check_password(self, password): ...\n",
            "app/auth.py": '''
                import sqlalchemy as sa

                from app import db
                from app.models import User


                def login(name, password):
                    user = db.session.scalar(sa.select(User).where(User.username == name))
                    user.check_password(password)
                    for other in db.session.scalars(sa.select(User).order_by(User.id)):
                        other.check_password(password)
            ''',
        }) as ws:
            result = ws.analyze()
            self.assertEqual(result.edge("app/auth.py#login", "calls", "app/models.py#User.check_password")["weight"], 2)

    def test_a_framework_is_recognised_in_its_own_repository(self):
        # Celery's own examples import celery from the repository itself.
        with Workspace({
            "pyproject.toml": '[project]\nname = "celery"\n',
            "celery/__init__.py": "from celery.app.base import Celery\n",
            "celery/app/__init__.py": "",
            "celery/app/base.py": "class Celery:\n    def task(self, *args, **kwargs):\n        return lambda f: f\n",
            "examples/app.py": "from celery import Celery\n\napp = Celery('x')\n\n\n@app.task\ndef add(x, y):\n    return x + y\n",
        }) as ws:
            result = ws.analyze()
            self.assertIn("handler", tags(result, "examples/app.py#add"))
            self.assertIn("entrypoint", tags(result, "examples/app.py"))

    def test_names_other_modules_import_are_no_unused_imports(self):
        # requests' compat.py imports for the other modules to import from it.
        with Workspace({
            "pkg/__init__.py": "",
            "pkg/compat.py": "from urllib.parse import quote, urlparse\nimport json\n\nstr = str\n",
            "pkg/api.py": "from .compat import quote\n\ndef f(x):\n    return quote(x)\n",
        }) as ws:
            diagnostics = ws.analyze(checks=True).fragment["analysis"]["diagnostics"]
            found = sorted((d["rule"], d["message"].split("'")[1]) for d in diagnostics if d["location"]["file"] == "pkg/compat.py")
            self.assertEqual(found, [("unused-import", "json"), ("unused-import", "urlparse")])


if __name__ == "__main__":
    unittest.main()
