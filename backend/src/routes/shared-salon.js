import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { supabase } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import logger from '../lib/logger.js';
import { salonSchemas, salonFailure, newSalonInvitation, hashSalonInvitation } from '../lib/shared-salon.js';

const router = Router();
router.use(requireAuth);
router.use((_req,res,next) => { res.set('Cache-Control','no-store'); next(); });
const inviteLimit = rateLimit({ windowMs:60*60*1000, limit:40, keyGenerator:req => req.beautician.id,
  standardHeaders:true, legacyHeaders:false, message:{ error:'Too many invitation attempts. Please try again in an hour.' } });

function parse(schema,input) {
  const result=schema.safeParse(input);
  if (!result.success) {
    const error=new Error(result.error.issues[0]?.message || 'Check the details and try again.');
    error.validation=true;
    throw error;
  }
  return result.data;
}
async function command(req,operation,salon=null,input={}) {
  const { data,error }=await supabase.rpc('salon_workspace_command',{
    p_actor:req.beautician.id,p_operation:operation,p_salon:salon,p_input:input,
  });
  if(error)throw error;
  if(!data)throw new Error('Missing salon response');
  return data;
}
function route(handler) {
  return async (req,res) => {
    try { await handler(req,res); }
    catch(error) {
      if(error.validation)return res.status(400).json({code:'SALON_VALIDATION',error:error.message});
      const { status,...body }=salonFailure(error);
      // Do not log invitation bodies, token hashes, email addresses or SQL detail.
      if(status>=500)logger.error({code:error?.code,operation:req.route?.path},'Shared salon request failed');
      res.status(status).json(body);
    }
  };
}
const salonId=req=>parse(salonSchemas.id,req.params.salonId);
const itemId=value=>parse(salonSchemas.id,value);
function verifiedEmail(req) {
  if(!req.user?.email || !req.user.email_confirmed_at) {
    const error=new Error('Verify the email address on your Florrie account before opening this invitation.');
    error.validation=true;
    throw error;
  }
  return req.user.email.toLowerCase().trim();
}

router.get('/',route(async(req,res)=>res.json(await command(req,'list'))));
router.post('/',route(async(req,res)=>res.status(201).json(await command(req,'create',null,parse(salonSchemas.create,req.body)))));
router.post('/invitations/preview',inviteLimit,route(async(req,res)=>{
  const {token}=parse(salonSchemas.preview,req.body);
  res.json(await command(req,'preview_invite',null,{token_hash:hashSalonInvitation(token),verified_email:verifiedEmail(req)}));
}));
router.post('/invitations/accept',inviteLimit,route(async(req,res)=>{
  const {token,...input}=parse(salonSchemas.accept,req.body);
  res.json(await command(req,'accept_invite',null,{...input,token_hash:hashSalonInvitation(token),verified_email:verifiedEmail(req)}));
}));
router.get('/:salonId',route(async(req,res)=>res.json(await command(req,'snapshot',salonId(req),parse(salonSchemas.range,req.query)))));
router.patch('/:salonId',route(async(req,res)=>res.json(await command(req,'edit',salonId(req),parse(salonSchemas.edit,req.body)))));
router.patch('/:salonId/sharing',route(async(req,res)=>res.json(await command(req,'sharing',salonId(req),parse(salonSchemas.sharing,req.body)))));
router.post('/:salonId/invitations',inviteLimit,route(async(req,res)=>{
  const input=parse(salonSchemas.invite,req.body);
  const {token,token_hash}=newSalonInvitation();
  const result=await command(req,'invite',salonId(req),{...input,token_hash});
  // Fragment keeps the bearer token out of server access logs and referrers.
  res.status(201).json({...result,join_path:`/salon#invite=${token}`});
}));
router.delete('/:salonId/invitations/:invitationId',route(async(req,res)=>res.json(await command(req,'revoke_invite',salonId(req),{invitation_id:itemId(req.params.invitationId)}))));
router.post('/:salonId/resources',route(async(req,res)=>res.status(201).json(await command(req,'resource_create',salonId(req),parse(salonSchemas.resourceCreate,req.body)))));
router.patch('/:salonId/resources/:resourceId',route(async(req,res)=>res.json(await command(req,'resource_edit',salonId(req),{...parse(salonSchemas.resourceEdit,req.body),resource_id:itemId(req.params.resourceId)}))));
router.post('/:salonId/reservations',route(async(req,res)=>res.status(201).json(await command(req,'reserve',salonId(req),parse(salonSchemas.reserve,req.body)))));
router.delete('/:salonId/reservations/:reservationId',route(async(req,res)=>res.json(await command(req,'cancel',salonId(req),{reservation_id:itemId(req.params.reservationId)}))));
router.post('/:salonId/leave',route(async(req,res)=>res.json(await command(req,'leave',salonId(req)))));
router.delete('/:salonId/members/:memberId',route(async(req,res)=>res.json(await command(req,'revoke_member',salonId(req),{member_id:itemId(req.params.memberId)}))));
router.delete('/:salonId',route(async(req,res)=>res.json(await command(req,'close',salonId(req)))));
export default router;
