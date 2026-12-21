let subject = require("../src/index");
let fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, execSync } = require("child_process");
const http = require("http");

jest.setTimeout(120000);

let exampleDir = path.join(__dirname, "../example");
let exampleDist = path.join(__dirname, "../example/dist");
const codeParent = path.join(__dirname, "../src/code");

function resolveOutputDir(funcName) {
  return path.join(codeParent, funcName, "public");
}

function resolveCodeDir(funcName) {
  return path.join(codeParent, funcName);
}

function hashOf(uri) {
  return crypto.createHash("md5").update(uri).digest("hex").slice(0, 8);
}

function expectedCodeDir(code, cwd, funcName) {
  if (funcName) return path.join(codeParent, funcName);
  const uri = path.isAbsolute(code) ? code : path.join(cwd || "", code);
  return path.join(codeParent, hashOf(uri));
}

function expectedOutputDir(code, cwd, funcName) {
  return path.join(expectedCodeDir(code, cwd, funcName), "public");
}

const expectedServeCommand = ["./node_modules/.bin/serve"];
const expectedServeArgs = ["public", "-l", "tcp://0.0.0.0:9000"];
const expectedServeArgsWithFallback = [
  "-s",
  "public",
  "-l",
  "tcp://0.0.0.0:9000",
];
const expectedServeArgsWithConfig = [
  "-c",
  "serve.json",
  "public",
  "-l",
  "tcp://0.0.0.0:9000",
];

test("resolveFunctionDir should use functionName from props", function () {
  const result = subject.resolveFunctionDir({
    props: { functionName: "my-blog", code: "./dist" },
    cwd: exampleDir,
  });
  expect(result.funcName).toBe("my-blog");
  expect(path.basename(result.codeDir)).toBe("my-blog");
  expect(result.publicDir).toBe(path.join(result.codeDir, "public"));
  expect(result.packageJsonPath).toBe(
    path.join(result.codeDir, "package.json"),
  );
});

test("resolveFunctionDir should hash codeUri when functionName is absent", function () {
  const result = subject.resolveFunctionDir({
    props: { code: "./dist" },
    cwd: exampleDir,
  });
  const expectedHash = crypto
    .createHash("md5")
    .update(path.join(exampleDir, "./dist"))
    .digest("hex")
    .slice(0, 8);
  expect(result.funcName).toBe(expectedHash);
  expect(path.basename(result.codeDir)).toBe(expectedHash);
});

test("cleanupStaleFunctionDirs should remove old function dirs but keep template entries", function () {
  const codeParent = path.join(__dirname, "../src/code");
  const staleDir = path.join(codeParent, "stale-func-999");
  fs.mkdirSync(staleDir, { recursive: true });

  try {
    subject.cleanupStaleFunctionDirs();

    expect(fs.existsSync(staleDir)).toBe(false);
    expect(fs.existsSync(path.join(codeParent, "package.json"))).toBe(true);
  } finally {
    if (fs.existsSync(staleDir)) {
      fs.rmSync(staleDir, { recursive: true, force: true });
    }
  }
});

test("should isolate function directories when functionName differs", async function () {
  const funcA = "test-isolation-a-999";
  const funcB = "test-isolation-b-999";
  const codeDirA = resolveCodeDir(funcA);
  const codeDirB = resolveCodeDir(funcB);
  const publicDirA = resolveOutputDir(funcA);
  const publicDirB = resolveOutputDir(funcB);

  try {
    const resultA = await subject(
      {
        cwd: exampleDir,
        props: {
          functionName: funcA,
          code: exampleDist,
          region: "cn-hangzhou",
        },
      },
      {},
    );
    expect(resultA.props.code).toBe(codeDirA);
    expect(fs.readdirSync(publicDirA)).toEqual(
      expect.arrayContaining(fs.readdirSync(exampleDist)),
    );
    expect(fs.existsSync(publicDirB)).toBe(false);

    const resultB = await subject(
      {
        cwd: exampleDir,
        props: {
          functionName: funcB,
          code: exampleDist,
          region: "cn-hangzhou",
        },
      },
      {},
    );
    expect(resultB.props.code).toBe(codeDirB);
    expect(fs.readdirSync(publicDirB)).toEqual(
      expect.arrayContaining(fs.readdirSync(exampleDist)),
    );
    expect(fs.readdirSync(publicDirA)).toEqual(
      expect.arrayContaining(fs.readdirSync(exampleDist)),
    );
  } finally {
    if (fs.existsSync(codeDirA))
      fs.rmSync(codeDirA, { recursive: true, force: true });
    if (fs.existsSync(codeDirB))
      fs.rmSync(codeDirB, { recursive: true, force: true });
  }
});

test("should isolate by codeUri hash when functionName is absent", async function () {
  const dirA = path.join(__dirname, "../example/dist");
  const dirB = path.join(__dirname, "../example/dist");
  const codeDirA = expectedCodeDir(dirA, exampleDir);
  const codeDirB = expectedCodeDir(dirB, exampleDir);

  // Same absolute path → same hash directory
  expect(codeDirA).toBe(codeDirB);

  // For distinct relative paths, verify hash differs
  const codeDirC = expectedCodeDir("./dist", exampleDir);
  const codeDirD = expectedCodeDir("./build", exampleDir);
  expect(codeDirC).not.toBe(codeDirD);
});

test("documentation should use complete-deploy instead of deprecated post-deploy hook", function () {
  const readme = fs.readFileSync(path.join(__dirname, "../readme.md"), "utf-8");

  expect(readme).not.toContain("post-deploy");
  expect(readme).toContain("complete-deploy");
});

test("publish ignore list excludes generated files but keeps runtime patches", function () {
  const signoreRules = fs
    .readFileSync(path.join(__dirname, "../.signore"), "utf-8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

  expect(signoreRules).toEqual(
    expect.arrayContaining([
      "node_modules/",
      ".worktrees/",
      ".temp/",
      ".tmp/",
      "src/code/node_modules/",
      "src/code/*/",
      "src/code/package-lock.json",
    ]),
  );
  expect(signoreRules.indexOf("!src/code/patches/")).toBeGreaterThan(
    signoreRules.indexOf("src/code/*/"),
  );
});

test("props.codeUri not present", async function () {
  try {
    await subject({}, {});
    fail();
  } catch (e) {
    expect(e.message).toBe("props.code not found.");
  }
});

test("path.cwd not present", async function () {
  let result = await subject(
    {
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {},
  );
  expect(result.props.code).toBe(expectedCodeDir(exampleDist));
});

test("default index.html", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {},
  );

  const codeDir = expectedCodeDir(exampleDist, exampleDir);
  const publicDir = expectedOutputDir(exampleDist, exampleDir);

  // content are copied from exampleDist to publicDir (plus generated serve.json)
  expect(fs.readdirSync(publicDir)).toEqual(
    expect.arrayContaining(fs.readdirSync(exampleDist)),
  );

  expect(result.props.runtime).toBe("custom.debian11");
  expect(result.props.code).toBe(codeDir);
  expect(result.props.caPort).toBe(9000);
  expect(result.props.customRuntimeConfig.command).toStrictEqual(
    expectedServeCommand,
  );
  expect(result.props.customRuntimeConfig.args).toStrictEqual(
    expectedServeArgs,
  );
  expect(fs.existsSync(path.join(publicDir, "serve.json"))).toBe(false);
});

test("relative codeUri", async function () {
  let originCodeUri = "./dist";
  let inputs = {
    cwd: exampleDir,
    props: {
      code: originCodeUri,
      region: "cn-hangzhou",
    },
  };
  let result = await subject(inputs, {});

  expect(result.props.code).toBe(expectedCodeDir("./dist", exampleDir));
});

test("custom index.htm", async function () {
  await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {
      index: "index.htm",
    },
  );
});

test("props.code is a symlink", async function () {
  const symlinkPath = path.join(__dirname, "../example/dist-link");
  // Clean up symlink if it exists from a previous test run
  if (fs.existsSync(symlinkPath)) {
    fs.rmSync(symlinkPath, { recursive: true, force: true });
  }
  // Create a junction (works without admin privileges on Windows) or symlink
  fs.symlinkSync(exampleDist, symlinkPath, "junction");

  const mockLogger = { debug: jest.fn(), info: jest.fn() };

  try {
    let result = await subject(
      {
        cwd: exampleDir,
        props: {
          code: symlinkPath,
          region: "cn-hangzhou",
        },
      },
      {},
      mockLogger,
    );

    const codeDir = expectedCodeDir(symlinkPath, exampleDir);
    const publicDir = expectedOutputDir(symlinkPath, exampleDir);

    // content are copied from the resolved actual directory to publicDir
    expect(fs.readdirSync(publicDir)).toEqual(
      expect.arrayContaining(fs.readdirSync(exampleDist)),
    );

    expect(result.props.code).toBe(codeDir);

    // Verify that the symlink was resolved and logger was called
    expect(mockLogger.debug).toHaveBeenCalledWith(
      expect.stringContaining("Resolved symbolic link to actual path:"),
    );
  } finally {
    // Clean up symlink after test
    fs.rmSync(symlinkPath, { recursive: true, force: true });
  }
});

test("should log startup banner with explicit website-fc-serve tag when supported", async function () {
  class TaggedLogger {
    constructor(context) {
      this.context = context;
      this.debug = jest.fn();
      this.info = jest.fn();
    }
  }

  TaggedLogger.info = jest.fn();

  const logger = new TaggedLogger("website");

  await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {},
    logger,
  );

  expect(TaggedLogger.info).toHaveBeenCalledWith(
    "website-fc-serve",
    expect.stringContaining("Thanks for using website-fc-serve"),
  );
  expect(logger.info).not.toHaveBeenCalled();
});

test("should log debug messages with explicit website-fc-serve tag when supported", async function () {
  class TaggedLogger {
    constructor(context) {
      this.context = context;
      this.debug = jest.fn();
      this.info = jest.fn();
    }
  }

  TaggedLogger.info = jest.fn();
  TaggedLogger.debug = jest.fn();

  const logger = new TaggedLogger("website");

  await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {},
    logger,
  );

  expect(TaggedLogger.debug).toHaveBeenNthCalledWith(
    1,
    "website-fc-serve",
    expect.stringContaining("inputs params:"),
  );
  expect(TaggedLogger.debug).toHaveBeenNthCalledWith(
    2,
    "website-fc-serve",
    expect.stringContaining("args params:"),
  );
  expect(TaggedLogger.debug).toHaveBeenNthCalledWith(
    3,
    "website-fc-serve",
    "npm install completed successfully",
  );
  expect(logger.debug).not.toHaveBeenCalled();
});

test("should log symlink resolution with explicit website-fc-serve tag when supported", async function () {
  const symlinkPath = path.join(__dirname, "../example/dist-link");
  if (fs.existsSync(symlinkPath)) {
    fs.rmSync(symlinkPath, { recursive: true, force: true });
  }
  fs.symlinkSync(exampleDist, symlinkPath, "junction");

  class TaggedLogger {
    constructor(context) {
      this.context = context;
      this.debug = jest.fn();
      this.info = jest.fn();
    }
  }

  TaggedLogger.info = jest.fn();
  TaggedLogger.debug = jest.fn();

  const logger = new TaggedLogger("website");

  try {
    await subject(
      {
        cwd: exampleDir,
        props: {
          code: symlinkPath,
          region: "cn-hangzhou",
        },
      },
      {},
      logger,
    );

    expect(TaggedLogger.debug).toHaveBeenCalledWith(
      "website-fc-serve",
      expect.stringContaining("Resolved symbolic link to actual path:"),
    );
    expect(logger.debug).not.toHaveBeenCalled();
  } finally {
    fs.rmSync(symlinkPath, { recursive: true, force: true });
  }
});

test("should prioritize user-provided runtime over default", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {
      runtime: "custom.debian12",
    },
  );

  expect(result.props.runtime).toBe("custom.debian12");
  expect(result.props.code).toBe(expectedCodeDir(exampleDist, exampleDir));
  expect(result.props.caPort).toBe(9000);
  expect(result.props.customRuntimeConfig.command).toStrictEqual(
    expectedServeCommand,
  );
  expect(result.props.customRuntimeConfig.args).toStrictEqual(
    expectedServeArgs,
  );
});

test("should add default Nodejs22 layer when no layers provided", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {},
  );

  expect(result.props.layers).toStrictEqual([
    "acs:fc:cn-hangzhou:official:layers/Nodejs22/versions/1",
  ]);
  expect(result.props.environmentVariables.PATH).toContain("/opt/nodejs22/bin");
});

test("should add default Nodejs22 layer when layers exist but no Nodejs layer", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
        layers: ["acs:fc:cn-hangzhou:official:layers/Python310/versions/1"],
      },
    },
    {},
  );

  expect(result.props.layers).toStrictEqual([
    "acs:fc:cn-hangzhou:official:layers/Nodejs22/versions/1",
    "acs:fc:cn-hangzhou:official:layers/Python310/versions/1",
  ]);
  expect(result.props.environmentVariables.PATH).toContain("/opt/nodejs22/bin");
});

test("should detect Nodejs version from existing layer and set nodejsBin accordingly", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
        layers: ["acs:fc:cn-hangzhou:official:layers/Nodejs20/versions/2"],
      },
    },
    {},
  );

  // Should NOT add default Nodejs22 layer
  expect(result.props.layers).toStrictEqual([
    "acs:fc:cn-hangzhou:official:layers/Nodejs20/versions/2",
  ]);
  expect(result.props.environmentVariables.PATH).toContain("/opt/nodejs20/bin");
  expect(result.props.environmentVariables.PATH).not.toContain(
    "/opt/nodejs22/bin",
  );
});

test("should use first matched Nodejs layer when multiple exist", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
        layers: [
          "acs:fc:cn-hangzhou:official:layers/Nodejs18/versions/1",
          "acs:fc:cn-hangzhou:official:layers/Nodejs22/versions/1",
        ],
      },
    },
    {},
  );

  expect(result.props.layers).toStrictEqual([
    "acs:fc:cn-hangzhou:official:layers/Nodejs18/versions/1",
    "acs:fc:cn-hangzhou:official:layers/Nodejs22/versions/1",
  ]);
  expect(result.props.environmentVariables.PATH).toContain("/opt/nodejs18/bin");
  // Verify only one nodejs bin path exists
  const pathEntries = result.props.environmentVariables.PATH.split(":");
  const nodejsBinEntries = pathEntries.filter((p) =>
    p.match(/\/opt\/nodejs\d+\/bin/),
  );
  expect(nodejsBinEntries).toHaveLength(1);
});

test("should throw error when no layers and no region provided", async function () {
  try {
    await subject(
      {
        cwd: exampleDir,
        props: {
          code: exampleDist,
        },
      },
      {},
    );
    fail();
  } catch (e) {
    expect(e.message).toBe(
      "props.region is required when no Nodejs layer is provided.",
    );
  }
});

test("should not use -s flag by default (fallbackToIndex defaults to false)", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {},
  );

  expect(result.props.customRuntimeConfig.args).toStrictEqual(
    expectedServeArgs,
  );
  expect(result.props.customRuntimeConfig.args).not.toContain("-s");
});

test("should use -s flag when fallbackToIndex is true", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {
      fallbackToIndex: true,
    },
  );

  expect(result.props.customRuntimeConfig.args).toStrictEqual(
    expectedServeArgsWithFallback,
  );
  expect(result.props.customRuntimeConfig.args[0]).toBe("-s");
});

test("should not use -s flag when fallbackToIndex is explicitly false", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {
      fallbackToIndex: false,
    },
  );

  expect(result.props.customRuntimeConfig.args).toStrictEqual(
    expectedServeArgs,
  );
  expect(result.props.customRuntimeConfig.args).not.toContain("-s");
});

test("should not require region when Nodejs layer is already provided", async function () {
  let result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        layers: ["acs:fc:cn-hangzhou:official:layers/Nodejs20/versions/1"],
      },
    },
    {},
  );

  expect(result.props.layers).toStrictEqual([
    "acs:fc:cn-hangzhou:official:layers/Nodejs20/versions/1",
  ]);
  expect(result.props.environmentVariables.PATH).toContain("/opt/nodejs20/bin");
});

test("should generate serve config for custom headers", async function () {
  const result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {
      headers: {
        "x-observe-app": "website",
        "x-observe-env": "prod",
      },
    },
  );

  expect(result.props.customRuntimeConfig.args).toStrictEqual(
    expectedServeArgsWithConfig,
  );
  const publicDir = expectedOutputDir(exampleDist, exampleDir);
  const serveConfigPath = path.join(publicDir, "serve.json");
  const serveConfig = JSON.parse(fs.readFileSync(serveConfigPath, "utf-8"));
  expect(serveConfig).toStrictEqual({
    headers: [
      {
        source: "**/*",
        headers: [
          { key: "x-observe-app", value: "website" },
          { key: "x-observe-env", value: "prod" },
        ],
      },
    ],
  });
});

test("should inject version header only when debug is true", async function () {
  const result = await subject(
    {
      cwd: exampleDir,
      props: {
        code: exampleDist,
        region: "cn-hangzhou",
      },
    },
    {
      debug: true,
    },
  );

  expect(result.props.customRuntimeConfig.args).toStrictEqual(
    expectedServeArgsWithConfig,
  );
  const publicDir = expectedOutputDir(exampleDist, exampleDir);
  const serveConfig = JSON.parse(
    fs.readFileSync(path.join(publicDir, "serve.json"), "utf-8"),
  );
  expect(serveConfig.headers[0].headers).toStrictEqual([
    {
      key: "x-website-fc-serve-version",
      value: require("../package.json").version,
    },
  ]);
});

test("should throw error for invalid headers argument", async function () {
  await expect(
    subject(
      {
        cwd: exampleDir,
        props: {
          code: exampleDist,
          region: "cn-hangzhou",
        },
      },
      {
        headers: "x-demo=1",
      },
    ),
  ).rejects.toThrow(
    "args.headers must be an object or an array of { key, value }.",
  );
});

const httpGet = (url) =>
  new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ data, res }));
    });
    req.on("error", reject);
  });

const waitForServer = async (url, timeoutMs) => {
  const startTime = Date.now();
  while (Date.now() - startTime < timeoutMs) {
    try {
      const { data } = await httpGet(url);
      return data;
    } catch (error) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error("Server did not become ready in time.");
};

const stopProcess = async (child, timeoutMs) => {
  if (!child || child.exitCode !== null) {
    return;
  }
  const closePromise = new Promise((resolve) => child.once("close", resolve));
  if (process.platform === "win32") {
    // On Windows with shell: true, child.kill() only kills the shell (cmd.exe),
    // not the spawned serve process. Use taskkill /T to kill the process tree.
    try {
      execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: "ignore" });
    } catch (error) {
      // Process may have already exited
    }
    await Promise.race([
      closePromise.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
    // Release child process references to avoid keeping the event loop alive
    child.removeAllListeners();
    child.unref();
  } else {
    child.kill();
    let closed = await Promise.race([
      closePromise.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
    if (closed || !child.pid) {
      return;
    }
    try {
      process.kill(child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") {
        throw error;
      }
    }
    closed = await Promise.race([
      closePromise.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
    if (!closed && child.exitCode === null) {
      throw new Error("Failed to stop serve process.");
    }
  }
};

const startServe = async (code = exampleDist, args = {}) => {
  const result = await subject(
    {
      cwd: exampleDir,
      props: {
        code,
        region: "cn-hangzhou",
      },
    },
    args,
  );

  const codeDir = result.props.code;

  const serveArgs = result.props.customRuntimeConfig.args;
  const serveBin = path.join(codeDir, "node_modules", ".bin", "serve");
  const serverProcess = spawn(serveBin, serveArgs, {
    cwd: codeDir,
    stdio: "inherit",
    // Only Windows needs a shell for the .cmd shim. On Unix kill serve directly.
    shell: process.platform === "win32",
  });

  try {
    await waitForServer("http://localhost:9000", 30000);
  } catch (error) {
    await stopProcess(serverProcess, 5000);
    throw error;
  }
  return { serverProcess, codeDir };
};

test("serve should return index.html content", async function () {
  const { serverProcess, codeDir } = await startServe();

  try {
    const { data } = await httpGet("http://localhost:9000");
    const indexHtml = fs.readFileSync(
      path.join(codeDir, "public", "index.html"),
      "utf-8",
    );
    expect(data).toContain(indexHtml.trim());
  } finally {
    await stopProcess(serverProcess, 5000);
  }
});

test("redirect from .html to clean URL should preserve query parameters", async function () {
  const { serverProcess, codeDir } = await startServe();

  // Create the test HTML file after startServe, since subject() overwrites public/
  const testHtmlPath = path.join(codeDir, "public", "customer-service.html");
  fs.writeFileSync(testHtmlPath, "<html><body>customer service</body></html>");

  try {
    // Request the .html URL with query parameters — serve's cleanUrls should
    // redirect to the clean URL while preserving the query string.
    const { res } = await httpGet(
      "http://localhost:9000/customer-service.html?user=1&from=test",
    );
    expect(res.statusCode).toBe(301);
    const location = res.headers.location;
    expect(location).toContain("/customer-service");
    expect(location).toContain("user=1");
    expect(location).toContain("from=test");
  } finally {
    fs.unlinkSync(testHtmlPath);
    await stopProcess(serverProcess, 5000);
  }
});

describe("existing serve.json", () => {
  let site, sourcePath, deployedPath;

  beforeAll(() => {
    const tempDir = path.join(__dirname, "../.tmp");
    fs.mkdirSync(tempDir, { recursive: true });
    site = fs.mkdtempSync(path.join(tempDir, "serve-"));
    fs.cpSync(exampleDist, site, { recursive: true });
    sourcePath = path.join(site, "serve.json");
    deployedPath = path.join(expectedOutputDir(site), "serve.json");
  });

  afterAll(() => {
    fs.rmSync(site, { recursive: true, force: true });
  });

  const deploy = (args) =>
    subject({ props: { code: site, region: "cn-hangzhou" } }, args);

  test.each([
    [
      "debug",
      { debug: true },
      "x-website-fc-serve-version",
      require("../package.json").version,
    ],
    ["custom headers", { headers: { "x-app": "site" } }, "x-app", "site"],
  ])(
    "%s preserves routing and existing header rules",
    async (_, args, key, value) => {
      const config = {
        cleanUrls: false,
        rewrites: [{ source: "/shop/**", destination: "/index.html" }],
        redirects: [{ source: "/old", destination: "/new", type: 301 }],
        headers: [
          {
            source: "**/*.html",
            headers: [{ key: "Cache-Control", value: "no-cache" }],
          },
          {
            source: "**/demo.html",
            headers: [{ key: "X-Page", value: "demo" }],
          },
        ],
      };
      const original = JSON.stringify(config);
      fs.writeFileSync(sourcePath, original);

      await deploy(args);

      expect(fs.readFileSync(sourcePath, "utf8")).toBe(original);
      expect(JSON.parse(fs.readFileSync(deployedPath, "utf8"))).toStrictEqual({
        ...config,
        headers: [
          { source: "**/*", headers: [{ key, value }] },
          ...config.headers,
        ],
      });
    },
  );

  test("leaves the file untouched when no headers are injected", async () => {
    const original = '{ "cleanUrls": false }\n';
    fs.writeFileSync(sourcePath, original);
    const { props } = await deploy({ debug: false });
    expect(fs.readFileSync(deployedPath, "utf8")).toBe(original);
    expect(props.customRuntimeConfig.args).toStrictEqual(expectedServeArgs);
  });

  test("injects headers without modifying a symlink target", async () => {
    const target = path.join(site, "settings.json");
    const original = '{"cleanUrls":false}';
    fs.writeFileSync(target, original);
    fs.rmSync(sourcePath, { force: true });
    fs.symlinkSync(target, sourcePath, "file");
    try {
      await deploy({ debug: true });
      expect(fs.readFileSync(target, "utf8")).toBe(original);
      expect(JSON.parse(fs.readFileSync(deployedPath, "utf8"))).toMatchObject({
        cleanUrls: false,
        headers: [{ headers: [{ key: "x-website-fc-serve-version" }] }],
      });
    } finally {
      fs.unlinkSync(sourcePath);
    }
  });

  test.each([
    "{",
    "[]",
    "null",
    '{"headers":null}',
    '{"headers":{}}',
    '{"headers":[{"source":"**/*","headers":{}}]}',
    '{"headers":[{"source":"**/*","headers":[{}]}]}',
  ])(
    "reports invalid configuration %s without overwriting it",
    async (original) => {
      fs.writeFileSync(sourcePath, original);
      await expect(deploy({ debug: true })).rejects.toThrow(/serve\.json/);
      expect(fs.readFileSync(deployedPath, "utf8")).toBe(original);
    },
  );

  test("keeps an existing global header instead of adding a duplicate", async () => {
    const original = JSON.stringify({
      headers: [
        {
          source: "**/*",
          headers: [{ key: "X-Website-FC-Serve-Version", value: "site" }],
        },
      ],
    });
    fs.writeFileSync(sourcePath, original);
    await deploy({
      debug: true,
      headers: { "x-website-fc-serve-version": "plugin" },
    });
    expect(fs.readFileSync(deployedPath, "utf8")).toBe(original);
  });

  test("serves path-specific headers before plugin defaults regardless of casing", async () => {
    fs.writeFileSync(
      sourcePath,
      JSON.stringify({
        cleanUrls: false,
        headers: [
          {
            source: "**/demo.*",
            headers: [{ key: "Cache-Control", value: "no-cache" }],
          },
          {
            source: "**/demo.html",
            headers: [{ key: "cache-control", value: "no-store" }],
          },
        ],
      }),
    );
    const { serverProcess } = await startServe(site, {
      debug: true,
      headers: {
        "cache-control": "max-age=3600",
        "X-Website-FC-Serve-Version": "custom",
      },
    });
    try {
      const { res: demo } = await httpGet("http://localhost:9000/demo.html");
      const { res: index } = await httpGet("http://localhost:9000/index.html");
      expect(demo.statusCode).toBe(200);
      expect(demo.headers["cache-control"]).toBe("no-store");
      expect(index.headers["cache-control"]).toBe("max-age=3600");
      expect(index.headers["x-website-fc-serve-version"]).toBe("custom");
    } finally {
      await stopProcess(serverProcess, 5000);
    }
  });
});
