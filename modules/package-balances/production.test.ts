import { describe, expect, it } from "vitest";
import { verifiedNeonPoolConfig } from "./production";
const target={host:"ep-fake-example.c-17.us-east-1.aws.neon.tech",database:"neondb"};
const uri=`postgresql://demo:synthetic-secret@${target.host}/neondb?sslmode=verify-full`;
describe("proteções do endpoint de produção",()=>{
  it("configura TLS verificado sem connectionString que possa sobrescrever SSL",()=>{
    const c=verifiedNeonPoolConfig(uri,target);
    expect(c.ssl).toEqual({rejectUnauthorized:true,servername:target.host});
    expect(c.connectionString).toBeUndefined();
    expect(c.host).toBe(target.host);
  });
  it("bloqueia endpoint pooler, projeto/host errado, SSL fraco, parâmetros de override e porta alternativa",()=>{
    for(const unsafe of [uri.replace("verify-full","require"),uri.replace("verify-full","disable"),uri+"&host=localhost",uri+"&sslmode=disable",uri+"&sslrootcert=bad",uri.replace("ep-fake-example","ep-fake-example-pooler"),uri.replace("/neondb","/otherdb"),uri.replace("/neondb",":5433/neondb"),"postgresql://demo:password@127.0.0.1/neondb?sslmode=verify-full"]){
      expect(()=>verifiedNeonPoolConfig(unsafe,target)).toThrow();
    }
    expect(()=>verifiedNeonPoolConfig(uri,{...target,host:"wrong.neon.tech"})).toThrow();
  });
});
