// Optional local agent. No remote database, production credentials or cloud
// sessions. Keep the local SQLite database outside every served directory.
import {mkdirSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, relative, isAbsolute, sep} from 'node:path';
import {investorHandler, scheduledCheck, scheduledReview} from '../api/_investor.mjs';

function localStore(sqlite) {
  function execute({sql, params}) {
    const previous = sqlite.prepare('SELECT total_changes() AS n').get().n;
    const results = sqlite.prepare(sql).all(...params);
    const changes = sqlite.prepare('SELECT total_changes() AS n').get().n - previous;
    return {success:true, results, meta:{changes}};
  }
  return {
    prepare(sql) {
      return {bind(...params) {
        const statement={sql,params};
        return {...statement, first:async()=>execute(statement).results[0]??null,
          all:async()=>execute(statement), run:async()=>execute(statement)};
      }};
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results=statements.map(execute);
        sqlite.exec('COMMIT');
        return results;
      } catch(error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export async function localInvestor({root, accessKey, openaiKey, directory=join(homedir(),'.tiger-foundation')}) {
  if(!accessKey)return null;
  if(accessKey.length<24 || accessKey.length>512 || accessKey===openaiKey)
    throw Error('Choose a separate local access key of 24 to 512 characters.');
  const {DatabaseSync}=await import('node:sqlite');
  mkdirSync(directory,{recursive:true,mode:0o700});
  const path=relative(root,realpathSync(directory));
  if(!isAbsolute(path) && path!=='..' && !path.startsWith('..'+sep))
    throw Error('Keep the private agent database outside the dashboard directory.');
  const sqlite=new DatabaseSync(join(directory,'investment.sqlite'));
  sqlite.exec('PRAGMA busy_timeout=3000');
  const db=localStore(sqlite);
  let timer, running=false;
  function settings(origin) {
    const env={INVESTOR_ORIGIN:origin,INVESTOR_LOCAL:true,INVESTOR_ACCESS_KEY:accessKey,
      INVESTOR_DB:db, INVESTOR_OPENAI_KEY:openaiKey};
    // Tracking starts only after the owner signs in and switches it on.
    // Automatic checks are read-only and use no local OpenAI credit.
    env.INVESTOR_REVIEWS={create:({params})=>scheduledReview({...env,INVESTOR_OPENAI_KEY:undefined},params)};
    return env;
  }
  return {
    async handle(req,res) {
      res.status=function(code){this.statusCode=code;return this;};
      return investorHandler(settings('http://'+req.headers.host))(req,res);
    },
    start(port) {
      const env=settings('http://127.0.0.1:'+port);
      const tick=async()=>{
        if(running)return;
        running=true;
        try { await scheduledCheck(env); }
        catch { console.warn('Local agent could not refresh. It will retry.'); }
        finally { running=false; }
      };
      timer=setInterval(tick,300000);
      timer.unref();
      void tick();
    },
    close(){clearInterval(timer);sqlite.close();},
  };
}
