
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const mysql = require('mysql2/promise');

const app = express();
const PORT = process.env.PORT || 3050;

app.use(cors());
app.use(bodyParser.json());

// Configuración de la conexión a MySQL
// Reemplaza con tus credenciales reales
const dbConfig = {
    host: '3.96.23.58',
    user: 'gm_admin_',
    password: 'TuPasswordFuerte123!', 
    database: 'gest'
};

const pool = mysql.createPool(dbConfig);

// --- ENDPOINTS ---

// Auth
app.post('/api/login', async (req, res) => {
    const { password } = req.body;
    try {
        // En un sistema real, buscarías en la tabla 'admins' y compararías el hash
        // Por ahora mantenemos la clave maestra 'admin123'
        if (password === 'admin123') {
            res.json({ success: true, token: 'iron-token-' + Date.now() });
        } else {
            res.status(401).json({ success: false, message: 'Contraseña incorrecta' });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
});

// Actualizar datos personales de un miembro
app.put('/api/members/:id', async (req, res) => {
    const { id } = req.params;
    const { name, email, phone, birthday } = req.body;

    try {
        // Ejecutamos el UPDATE solo en los campos permitidos
        const [result] = await pool.query(
            `UPDATE members 
             SET name = ?, email = ?, phone = ?, birthday = ? 
             WHERE id = ?`,
            [
                name, 
                email || null, 
                phone || null, 
                birthday || null, 
                id
            ]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ message: "Socio no encontrado" });
        }

        console.log(`LOG: Socio ${id} actualizado correctamente`);
        res.json({ success: true, message: "Datos actualizados" });

    } catch (error) {
        console.error("ERROR SQL AL ACTUALIZAR:", error.sqlMessage);
        res.status(500).json({ 
            message: "Error al actualizar: " + error.sqlMessage 
        });
    }
});

// Obtener historial de asistencias por día
app.get('/api/attendance', async (req, res) => {
    const { date } = req.query; // Espera formato YYYY-MM-DD
    const targetDate = date || new Date().toISOString().split('T')[0];

    try {
        const [rows] = await pool.query(`
            SELECT 
                c.id, 
                c.member_id as memberId, 
                m.name as memberName, 
                c.checkin_time as checkinTime,
                p.name as planName
            FROM checkins c
            JOIN members m ON c.member_id = m.id
            LEFT JOIN plans p ON m.plan_id = p.id
            WHERE DATE(c.checkin_time) = ?
            ORDER BY c.checkin_time DESC
        `, [targetDate]);
        
        res.json(rows);
    } catch (error) {
        console.error("Error al obtener asistencias:", error);
        res.status(500).json({ message: error.message });
    }
});

// Miembros
app.get('/api/members', async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT 
                id, name, email, phone, 
                join_date as joinDate, 
                birthday, 
                expiry_date as expiryDate, 
                status, 
                plan_id as planId 
            FROM members 
            ORDER BY join_date DESC
        `);
        res.json(rows);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
});

app.post('/api/members', async (req, res) => {
    const m = req.body;

    // Limpiamos el ID para dejar solo los números
    let cleanPlanId = m.planId.toString().replace('plan-', '');

    try {
        await pool.query(
            `INSERT INTO members (id, name, email, phone, join_date, birthday, expiry_date, status, plan_id) 
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                m.id, 
                m.name, 
                m.email, 
                m.phone || null, 
                m.joinDate, 
                m.birthday || null, 
                m.expiryDate, 
                m.status || 'ACTIVE', 
                m.planId // OJO: Si sigue siendo muy grande, fallará a menos que sea BIGINT o VARCHAR
            ]
        );
        res.status(201).json(m);
    } catch (error) {
        console.error("DEBUG ERROR:", error);
        res.status(500).json({ message: "Error: " + error.sqlMessage });
    }
});
app.delete('/api/members/:id', async (req, res) => {
    try {
        await pool.query('DELETE FROM members WHERE id = ?', [req.params.id]);
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
});

app.post('/api/members/:id/renew', async (req, res) => {
    const { id } = req.params;
    const { planId, sale } = req.body;
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [planRows] = await connection.query('SELECT * FROM plans WHERE id = ?', [planId]);
        const [memberRows] = await connection.query('SELECT expiry_date FROM members WHERE id = ?', [id]);

        if (planRows.length === 0 || memberRows.length === 0) throw new Error('No encontrado');

        const plan = planRows[0];
        const currentExpiry = new Date(memberRows[0].expiry_date);
        const today = new Date();
        
        const startDate = currentExpiry > today ? currentExpiry : today;
        const newExpiry = new Date(startDate);

        // LÓGICA DE DURACIÓN FLEXIBLE
        if (plan.duration_unit === 'day') {
            newExpiry.setDate(newExpiry.getDate() + plan.duration_value);
        } else if (plan.duration_unit === 'month') {
            newExpiry.setMonth(newExpiry.getMonth() + plan.duration_value);
        } else if (plan.duration_unit === 'year') {
            newExpiry.setFullYear(newExpiry.getFullYear() + plan.duration_value);
        }

        const expiryStr = newExpiry.toISOString().split('T')[0];

        await connection.query(
            'UPDATE members SET expiry_date = ?, plan_id = ?, status = "ACTIVE" WHERE id = ?',
            [expiryStr, planId, id]
        );

        // ... resto de los inserts de sales y sale_items ...

        await connection.commit();
        res.json({ message: "Renovado", newExpiry: expiryStr });
    } catch (error) {
        await connection.rollback();
        res.status(500).json({ message: error.message });
    } finally {
        connection.release();
    }
});

// Endpoint para buscar un socio específico por ID (Kiosko)
// Endpoint para buscar un socio por ID o por Teléfono (Kiosko)
app.get('/api/members/lookup/:query', async (req, res) => {
    const { query } = req.params;
    try {
        const [rows] = await pool.query(
            `SELECT 
                m.id, 
                m.name, 
                m.email, 
                m.phone,
                m.birthday, 
                m.expiry_date as expiryDate, 
                m.status, 
                m.plan_id as planId,
                p.name as planName
             FROM members m
             LEFT JOIN plans p ON m.plan_id = p.id
             WHERE m.id = ? OR m.phone = ?`, // Busca en ambas columnas
            [query, query]
        );

        if (rows.length === 0) {
            return res.status(404).json({ message: "Socio no encontrado" });
        }

        res.json(rows[0]);
    } catch (error) {
        console.error("Error en lookup:", error);
        res.status(500).json({ message: error.message });
    }
});
// Productos
app.get('/api/products', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT id, name, price, stock, category, image_url as image FROM products');
        res.json(rows);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
});

app.post('/api/products', async (req, res) => {
    const p = req.body;
    
    // LOG: Ver qué datos llegan exactamente
    console.log("Insertando producto:", p);

    try {
        await pool.query(
            'INSERT INTO products (id, name, price, stock, category, image_url) VALUES (?, ?, ?, ?, ?, ?)',
            [p.id, p.name, p.price, p.stock, p.category, p.image]
        );
        res.status(201).json(p);
    } catch (error) {
        // LOG: Ver el error real de MySQL en la consola del servidor
        console.error("DEBUG ERROR SQL:", error.sqlMessage);
        res.status(500).json({ 
            message: "Error en la base de datos: " + error.sqlMessage 
        });
    }
});

// Ventas y Cierre de Caja
app.get('/api/sales', async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT s.id, s.member_id as memberId, s.subtotal, s.discount, s.total, s.sale_date as date, s.sale_type as type,
            JSON_ARRAYAGG(JSON_OBJECT('name', si.name, 'quantity', si.quantity, 'price', si.price)) as items
            FROM sales s
            LEFT JOIN sale_items si ON s.id = si.sale_id
            GROUP BY s.id
            ORDER BY s.sale_date DESC
        `);
        res.json(rows);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
});

app.post('/api/sales', async (req, res) => {
    const sale = req.body;
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // 1. Insertar cabecera de venta
        await connection.query(
            'INSERT INTO sales (id, member_id, subtotal, discount, total, sale_type) VALUES (?, ?, ?, ?, ?, ?)',
            [sale.id, sale.memberId, sale.subtotal, sale.discount, sale.total, sale.type]
        );

        // 2. Insertar items y actualizar stock si es producto
        for (const item of sale.items) {
            await connection.query(
                'INSERT INTO sale_items (sale_id, product_id, name, quantity, price) VALUES (?, ?, ?, ?, ?)',
                [sale.id, item.productId, item.name, item.quantity, item.price]
            );

            if (sale.type === 'PRODUCT') {
                await connection.query(
                    'UPDATE products SET stock = stock - ? WHERE id = ?',
                    [item.quantity, item.productId]
                );
            }
        }

        await connection.commit();
        res.status(201).json(sale);
    } catch (error) {
        await connection.rollback();
        res.status(500).json({ message: error.message });
    } finally {
        connection.release();
    }
});

// Planes
app.get('/api/plans', async (req, res) => {
    try {
        // Seleccionamos los nuevos campos y usamos alias para mantener compatibilidad con tu Frontend
        const [rows] = await pool.query(`
            SELECT 
                id, 
                name, 
                price, 
                duration_value as duration_value, 
                duration_unit as duration_unit, 
                description 
            FROM plans
        `);
        res.json(rows);
    } catch (error) {
        console.error("Error al obtener planes:", error);
        res.status(500).json({ message: "Error al cargar planes: " + error.message });
    }
});

app.post('/api/plans', async (req, res) => {
    const p = req.body;
    
    // LOG DE CONTROL: Mira esto en tu terminal negra de Node.js
    console.log("=== Intentando crear nuevo plan ===");
    console.log("Datos recibidos:", p);

    try {
        // Verificamos que no falten datos críticos antes de la consulta
        if (!p.id || !p.duration_unit) {
            console.error("LOG: Faltan campos obligatorios en el body");
            return res.status(400).json({ message: "Faltan datos obligatorios (id o unidad)" });
        }

        await pool.query(
            'INSERT INTO plans (id, name, price, duration_value, duration_unit, description) VALUES (?, ?, ?, ?, ?, ?)',
            [
                p.id, 
                p.name, 
                p.price, 
                p.duration_value, 
                p.duration_unit, 
                p.description || null
            ]
        );
        
        console.log("LOG: Plan guardado con éxito en la BD");
        res.status(201).json(p);

    } catch (error) {
        // Este es el log que me tienes que pasar si falla
        console.error("!!! ERROR SQL AL CREAR PLAN !!!");
        console.error("Mensaje:", error.sqlMessage);
        console.error("Código de error:", error.code);
        
        res.status(500).json({ 
            message: "Error en la base de datos: " + error.sqlMessage,
            code: error.code
        });
    }
});
app.delete('/api/plans/:id', async (req, res) => {
    try {
        await pool.query('DELETE FROM plans WHERE id = ?', [req.params.id]);
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ message: "No se puede eliminar: el plan podría estar en uso por socios." });
    }
});

// Accesos (Check-in)
app.post('/api/checkin', async (req, res) => {
    const { memberId } = req.body;
    try {
        // Verificar si existe el socio
        const [members] = await pool.query('SELECT name FROM members WHERE id = ?', [memberId]);
        if (members.length === 0) return res.status(404).json({ success: false });

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        await pool.query('INSERT INTO checkins (member_id, checkin_time) VALUES (?, ?)', [memberId, now]);
        
        res.json({ success: true, lastCheckIn: now });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
});

app.listen(PORT, () => {
    console.log(`IronCore Backend (MySQL) activo en puerto ${PORT}`);
});
