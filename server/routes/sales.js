/**
 * sales
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import express from 'express';
import db, { generateId } from '../db.js';
import { authenticateToken, requireRoles } from './auth.js';
import { sendEmail } from '../utils/mailer.js';
import { getBusinessDateIso } from '../utils/businessDate.js';

const router = express.Router();
const CAN_VIEW_SALES_PIPELINE = ['Sales', 'Management', 'GM', 'Dev'];
const CAN_VIEW_PIPELINE_SUMMARY = ['Sales', 'Accounting', 'HR', 'Management', 'GM', 'Dev'];
const SALES_STAGES = ['Lead', 'Qualification', 'Proposal', 'Negotiation', 'Closing/Won', 'Lost'];
const CUSTOMER_TYPES = new Set(['FTTH', 'Enterprise']);
const TERMINAL_STAGES = new Set(['Closing/Won', 'Lost']);
const MAX_SALE_AMOUNT = 1_000_000_000_000;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function textInput(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function createDeploymentFromSale(sale) {
  const depId = generateId('deployment', 'DEP');
  const paymentDate = getBusinessDateIso();
  db.prepare(`
    INSERT INTO deployments (
      id, sale_id, customer_name, customer_type, email, phone, location, plan, amount,
      payment_mode, status, date_of_payment, sales_made_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Bank Transfer', 'Awaiting Splicing', ?, ?)
  `).run(
    depId,
    sale.id,
    sale.customer_name,
    sale.customer_type || 'FTTH',
    sale.contact_email || '',
    sale.contact_phone || '',
    sale.location,
    sale.proposed_plan,
    sale.amount,
    paymentDate,
    sale.sales_rep_id || ''
  );
  return depId;
}

function notifyDeploymentQueued(sale, io) {
  const hods = db.prepare(`
    SELECT id, email FROM users
    WHERE roles LIKE '%"HOD Fiber"%' OR roles LIKE '%"HOD NOC"%'
  `).all();
  const emails = hods.filter((hod) => hod.email).map((hod) => hod.email).join(',');

  for (const hod of hods) {
    db.prepare(`INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, 'Deployment')`)
      .run(hod.id, 'New Deployment Auto-Queued', `Deal closed for ${sale.customer_name}. Provisioning required.`);
  }

  if (emails) {
    sendEmail(
      emails,
      'New Automated Deployment',
      `Sales deal won for ${sale.customer_name} at ${sale.location}. A new deployment has been automatically queued for provisioning.`
    );
  }
  io?.emit('erp-data-changed');
}

router.get('/pipeline', authenticateToken, requireRoles(CAN_VIEW_SALES_PIPELINE), (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  return res.json(db.prepare(`
    SELECT id, customer_name, customer_type, contact_email, contact_phone, location,
      proposed_plan, amount, stage
    FROM sales_pipeline
    ORDER BY created_at DESC
  `).all());
});

router.get('/summary', authenticateToken, requireRoles(CAN_VIEW_PIPELINE_SUMMARY), (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const pipelineValue = db.prepare(`
      SELECT coalesce(sum(amount), 0) AS total_value
      FROM sales_pipeline
      WHERE coalesce(stage, '') NOT IN ('Closing/Won', 'Lost')
    `).get().total_value;
    return res.json({ pipeline_value: Number(pipelineValue) || 0 });
  } catch (error) {
    logServerError('sales_pipeline_summary_could_not_be_loaded', error, req);
    return res.status(500).json({ message: 'Sales pipeline summary could not be loaded.' });
  }
});

router.post('/pipeline', authenticateToken, requireRoles(['Sales', 'Management', 'GM', 'Dev']), (req, res) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const customerName = textInput(body.customer_name);
  const customerType = body.customer_type === undefined ? 'FTTH' : textInput(body.customer_type);
  const contactEmail = textInput(body.contact_email);
  const contactPhone = textInput(body.contact_phone);
  const location = textInput(body.location);
  const surveyDetails = textInput(body.survey_details);
  const proposedPlan = textInput(body.proposed_plan);
  const rawAmount = typeof body.amount === 'string' ? body.amount.replace(/[₦,$,\s]/g, '') : body.amount;
  const parsedAmount = Number(rawAmount);
  const amount = Number.isFinite(parsedAmount) ? Math.round(parsedAmount * 100) / 100 : Number.NaN;
  const stage = body.stage === undefined ? 'Lead' : (textInput(body.stage) || 'Lead');

  if (!customerName || !location || !proposedPlan) {
    return res.status(400).json({ message: 'Customer name, location, and proposed plan are required.' });
  }
  if (customerName.length > 160 || location.length > 240 || proposedPlan.length > 120
    || surveyDetails.length > 2000 || CONTROL_CHARACTERS.test(customerName)
    || CONTROL_CHARACTERS.test(location) || CONTROL_CHARACTERS.test(proposedPlan)
    || CONTROL_CHARACTERS.test(surveyDetails)) {
    return res.status(400).json({ message: 'Sales lead text fields exceed the allowed length or contain invalid control characters.' });
  }
  if (!CUSTOMER_TYPES.has(customerType)) {
    return res.status(400).json({ message: 'Choose FTTH or Enterprise as the customer type.' });
  }
  if (contactEmail.length > 254 || (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail))) {
    return res.status(400).json({ message: 'Enter a valid contact email address.' });
  }
  if (contactPhone.length > 64 || CONTROL_CHARACTERS.test(contactPhone)) {
    return res.status(400).json({ message: 'Contact phone must be 64 characters or fewer.' });
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_SALE_AMOUNT) {
    return res.status(400).json({ message: 'Expected deal value must be greater than zero and within the supported limit.' });
  }
  if (!SALES_STAGES.includes(stage)) {
    return res.status(400).json({ message: 'Select a valid sales stage.' });
  }

  try {
    const createSale = db.transaction(() => {
      const saleId = generateId('sale', 'SALE');
      db.prepare(`
        INSERT INTO sales_pipeline (
          id, customer_name, customer_type, contact_email, contact_phone, location,
          survey_details, proposed_plan, amount, stage, sales_rep_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        saleId,
        customerName,
        customerType,
        contactEmail,
        contactPhone,
        location,
        surveyDetails || 'Optical survey pending',
        proposedPlan,
        amount,
        stage,
        req.user.id
      );

      const sale = db.prepare('SELECT * FROM sales_pipeline WHERE id = ?').get(saleId);
      const deploymentId = stage === 'Closing/Won' ? createDeploymentFromSale(sale) : null;
      return { sale, deploymentId };
    });

    const { sale, deploymentId } = createSale();
    if (deploymentId) notifyDeploymentQueued(sale, req.io);
    req.io?.emit('erp-data-changed');
    res.status(201).json({ id: sale.id, deployment_id: deploymentId });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The sales lead could not be saved because a linked record is invalid.' });
    }
    logServerError('sales_lead_creation_failed', error, req);
    res.status(500).json({ message: 'The sales lead could not be saved.' });
  }
});

router.patch('/pipeline/:id/stage', authenticateToken, requireRoles(['Sales', 'Management', 'GM', 'Dev']), (req, res) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const { stage } = body;
  if (!SALES_STAGES.includes(stage)) {
    return res.status(400).json({ message: 'Select a valid sales stage.' });
  }

  try {
    const updateStage = db.transaction(() => {
      const sale = db.prepare('SELECT * FROM sales_pipeline WHERE id = ?').get(req.params.id);
      if (!sale) return { notFound: true };
      if (TERMINAL_STAGES.has(sale.stage) && sale.stage !== stage) {
        return { conflict: true, currentStage: sale.stage };
      }

      if (sale.stage !== stage) {
        db.prepare('UPDATE sales_pipeline SET stage = ? WHERE id = ?').run(stage, sale.id);
        sale.stage = stage;
      }

      let deploymentId = null;
      let createdDeployment = false;
      if (stage === 'Closing/Won') {
        const existingDeployment = db.prepare('SELECT id FROM deployments WHERE sale_id = ?').get(sale.id);
        if (existingDeployment) {
          deploymentId = existingDeployment.id;
        } else {
          deploymentId = createDeploymentFromSale(sale);
          createdDeployment = true;
        }
      }
      return { sale, deploymentId, createdDeployment };
    });

    const result = updateStage();
    if (result.notFound) return res.status(404).json({ message: 'Deal not found.' });
    if (result.conflict) {
      return res.status(409).json({ message: `A deal marked ${result.currentStage} cannot be moved to another stage.` });
    }

    if (result.createdDeployment) notifyDeploymentQueued(result.sale, req.io);
    req.io?.emit('erp-data-changed');
    res.json({ message: `Deal advanced to ${stage}.`, deployment_id: result.deploymentId });
  } catch (error) {
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ message: 'The deal stage could not be saved because a linked record is invalid.' });
    }
    logServerError('sales_stage_update_failed', error, req);
    res.status(500).json({ message: 'The deal stage could not be saved.' });
  }
});

export default router;
